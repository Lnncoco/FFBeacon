import type { Database } from 'bun:sqlite';
import {
  type FfmpegInfo,
  type MediaFacts,
  SUGGEST_VERSION,
  type SuggestData,
  type SuggestReasonCode,
  type SuggestRequest,
  type SuggestTier,
  type SuggestTierName,
} from '@ffbeacon/contract';
import type { CapabilitySnapshot } from '@ffbeacon/ffmpeg';
import { AppError } from '../../infra/errors';
import { getMediaById } from '../repo/media';
import { getPresetByName } from '../repo/presets';
import { expandOrThrow } from './params';
import type { ProbeIo } from './probe';
import { resolveMedia } from './resolve-media';

/** Candidate encoders in preference order; the snapshot gates availability. */
const PREFERRED_ENCODERS = [
  { name: 'libx264', codec: 'h264' as const, hwaccel: 'none' as const },
  { name: 'libx265', codec: 'hevc' as const, hwaccel: 'none' as const },
  { name: 'h264_nvenc', codec: 'h264' as const, hwaccel: 'nvenc' as const },
] as const;

/**
 * Bits per pixel per frame at each encoder's `balanced` anchor (ffmpeg.md §5.1
 * defaults), scaled by the CRF doubling step. Rough by design: suggest always
 * labels its numbers `estimated: true`.
 */
const BPP_AT_BALANCED: Record<string, { bpp: number; anchor: number; step: number }> = {
  libx264: { bpp: 0.1, anchor: 23, step: 6 },
  libx265: { bpp: 0.065, anchor: 28, step: 6 },
  libsvtav1: { bpp: 0.05, anchor: 35, step: 9 },
  'libvpx-vp9': { bpp: 0.07, anchor: 32, step: 9 },
  h264_nvenc: { bpp: 0.1, anchor: 26, step: 6 },
};

/** Realtime multiple at 1080p30 with the default `medium` speed. */
const SPEED_FACTOR_1080P = 3;

const TIER_ORDER: readonly SuggestTierName[] = ['quality', 'balanced', 'small'];

export interface SuggestRuntime {
  ffmpeg: FfmpegInfo;
  capabilities?: CapabilitySnapshot | null;
  /** Test seam for the synchronous `--source` probe. */
  probeIo?: ProbeIo;
}

/**
 * Builds 2–3 candidate tiers (docs/spec.md §5.2 `suggest`). Read-only except
 * that `--source` probes and caches the media row, exactly like
 * `trial --source`; no task rows are written and nothing is executed.
 */
export async function suggestTiers(
  db: Database,
  request: SuggestRequest,
  runtime: SuggestRuntime,
): Promise<SuggestData> {
  const media = await resolveMedia(db, request, {
    ffmpeg: runtime.ffmpeg,
    probeIo: runtime.probeIo,
  });
  const facts = mediaFacts(db, media.id);
  if (!facts) {
    throw new AppError(
      'input_unreadable',
      'The media row has no usable facts.',
      'Probe the source again, then ask for suggestions.',
      { reason: 'media_facts_missing' },
    );
  }

  const encoder = pickEncoder(runtime.capabilities ?? null);
  const base = baseParams(db, request, encoder);

  const tiers =
    request.target_size_mb != null
      ? targetTiers(base, request.target_size_mb, encoder, facts)
      : qualityTiers(base, encoder, facts);

  return {
    media_id: media.id,
    estimated: true,
    suggest_version: SUGGEST_VERSION,
    target_size_mb: request.target_size_mb ?? null,
    tiers,
  };
}

function mediaFacts(db: Database, mediaId: string): MediaFacts | null {
  const media = getMediaById(db, mediaId);
  if (!media?.facts_json) {
    return null;
  }
  try {
    return JSON.parse(media.facts_json) as MediaFacts;
  } catch {
    return null;
  }
}

function pickEncoder(capabilities: CapabilitySnapshot | null): (typeof PREFERRED_ENCODERS)[number] {
  for (const candidate of PREFERRED_ENCODERS) {
    if (!capabilities || capabilities.encoders[candidate.name] === true) {
      return candidate;
    }
  }
  throw new AppError(
    'encoder_missing',
    'No suggested encoder is available in this ffmpeg build.',
    'Run `ffbeacon doctor` to see which encoders verified, then pick params manually.',
    { encoders: PREFERRED_ENCODERS.map((candidate) => candidate.name) },
  );
}

/** Preset anchor, or the codec default when no preset was requested. */
function baseParams(
  db: Database,
  request: SuggestRequest,
  encoder: (typeof PREFERRED_ENCODERS)[number],
): Record<string, unknown> {
  const video: Record<string, unknown> = { codec: encoder.codec, hwaccel: encoder.hwaccel };
  if (request.preset === undefined) {
    return { video };
  }
  const preset = getPresetByName(db, request.preset);
  if (!preset) {
    throw new AppError(
      'not_found',
      'The requested preset does not exist.',
      'Run `ffbeacon presets` to list the saved names.',
      { reason: 'preset_not_found' },
    );
  }
  const presetParams = preset.params_json ? JSON.parse(preset.params_json) : {};
  const presetVideo =
    presetParams && typeof presetParams === 'object' && !Array.isArray(presetParams)
      ? (presetParams as Record<string, unknown>).video
      : null;
  // The picked encoder forces codec/hwaccel, but every other video field of the
  // preset (quality, speed, pixel_format, ...) anchors the ladder.
  const mergedVideo =
    presetVideo && typeof presetVideo === 'object' && !Array.isArray(presetVideo)
      ? { ...(presetVideo as Record<string, unknown>), ...video }
      : video;
  return {
    ...((presetParams && typeof presetParams === 'object' && !Array.isArray(presetParams)
      ? (presetParams as Record<string, unknown>)
      : {}) as Record<string, unknown>),
    video: mergedVideo,
  };
}

function qualityTiers(
  base: Record<string, unknown>,
  encoder: (typeof PREFERRED_ENCODERS)[number],
  facts: MediaFacts,
): SuggestTier[] {
  const video = base.video as Record<string, unknown>;
  const anchor = typeof video.quality === 'number' ? video.quality : balancedAnchor(encoder.name);
  const offsets: Record<SuggestTierName, number> = { quality: -5, balanced: 0, small: 5 };
  const bitrate = typeof video.bitrate === 'number' ? video.bitrate : null;

  return TIER_ORDER.map((tier) => {
    const quality = Math.max(0, anchor + offsets[tier]);
    const tierVideo: Record<string, unknown> =
      bitrate === null
        ? { ...video, quality }
        : {
            ...video,
            quality: null,
            bitrate: Math.round(bitrate * bitrateScale(tier)),
          };
    const params = expandOrThrow(
      { ...base, video: tierVideo },
      { duration_ms: facts.duration_ms, facts },
    );
    const reason = reasonFor(tier, encoder, quality, facts);
    return {
      tier,
      params,
      estimated_output_mb: estimateOutputMb(encoder, quality, facts),
      estimated_seconds: estimateSeconds(facts, false),
      reason_code: reason.code,
      reason: reason.text,
    };
  });
}

function targetTiers(
  base: Record<string, unknown>,
  targetMb: number,
  encoder: (typeof PREFERRED_ENCODERS)[number],
  facts: MediaFacts,
): SuggestTier[] {
  const scales: Record<SuggestTierName, number> = { quality: 1.25, balanced: 1, small: 0.7 };
  return TIER_ORDER.map((tier) => {
    const mb = Math.max(1, Math.round(targetMb * scales[tier] * 100) / 100);
    const params = expandOrThrow(
      {
        ...base,
        video: { ...(base.video as Record<string, unknown>), quality: null },
        target_size_mb: mb,
      },
      { duration_ms: facts.duration_ms, facts },
    );
    return {
      tier,
      params,
      estimated_output_mb: mb,
      estimated_seconds: estimateSeconds(facts, true),
      reason_code: 'target_size',
      reason: `Two-pass ${encoder.name} aims for ${mb} MB (±5%); quality flags are ignored.`,
    };
  });
}

function balancedAnchor(encoderName: string): number {
  return BPP_AT_BALANCED[encoderName]?.anchor ?? 23;
}

function bitrateScale(tier: SuggestTierName): number {
  return tier === 'quality' ? 1.5 : tier === 'small' ? 0.6 : 1;
}

function estimateOutputMb(
  encoder: (typeof PREFERRED_ENCODERS)[number],
  quality: number,
  facts: MediaFacts,
): number | null {
  const durationS = facts.duration_ms !== null ? facts.duration_ms / 1000 : null;
  const pixels =
    (facts.display_width ?? facts.width ?? 0) * (facts.display_height ?? facts.height ?? 0);
  const fps = facts.avg_fps ?? facts.fps ?? 30;
  if (durationS === null || pixels <= 0) {
    return null;
  }
  const model = BPP_AT_BALANCED[encoder.name];
  const bpp = model.bpp * 2 ** ((model.anchor - quality) / model.step);
  const megabits = (pixels * fps * bpp * durationS) / 1_000_000;
  return Math.round((megabits / 8) * 100) / 100;
}

function estimateSeconds(facts: MediaFacts, twoPass: boolean): number | null {
  const durationS = facts.duration_ms !== null ? facts.duration_ms / 1000 : null;
  if (durationS === null) {
    return null;
  }
  const pixels =
    (facts.display_width ?? facts.width ?? 0) * (facts.display_height ?? facts.height ?? 0);
  const factor = pixels > 0 ? (SPEED_FACTOR_1080P * 1920 * 1080) / pixels : SPEED_FACTOR_1080P;
  const realtime = Math.max(0.25, factor);
  return Math.round((durationS / realtime) * (twoPass ? 2 : 1) * 10) / 10;
}

function reasonFor(
  tier: SuggestTierName,
  encoder: (typeof PREFERRED_ENCODERS)[number],
  quality: number,
  facts: MediaFacts,
): { code: SuggestReasonCode; text: string } {
  const label =
    tier === 'quality'
      ? 'keeps near-source detail'
      : tier === 'balanced'
        ? 'balances size and quality'
        : 'trades detail for a much smaller file';
  const code: SuggestReasonCode =
    tier === 'quality' ? 'crf_quality' : tier === 'balanced' ? 'balanced_default' : 'size_tradeoff';
  const suffix = facts.hdr ? ' · the HDR source is tonemapped to SDR (auto)' : '';
  return { code, text: `${encoder.name} CRF ${quality} ${label}${suffix}` };
}
