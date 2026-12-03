import type { MediaFacts } from '@ffbeacon/contract';
import type { MediaItem } from '../hooks/useMediaProbe';

/** Partial-aware totals for one batch of probed items (single source). */
export interface MediaSummary {
  files: number;
  ready: number;
  failed: number;
  durationMs: number | null;
  /** Some items still lack duration; totals are lower bounds. */
  durationPartial: boolean;
  bytes: number | null;
  bytesPartial: boolean;
  /** Facts of the ready items, for feature flags and HDR hints. */
  facts: MediaFacts[];
}

export function summarizeItems(items: readonly MediaItem[]): MediaSummary {
  let ready = 0;
  let failed = 0;
  let durationMs = 0;
  let durationCount = 0;
  let bytes = 0;
  let bytesCount = 0;
  const facts: MediaFacts[] = [];

  for (const item of items) {
    if (item.probe.status === 'ready') {
      ready += 1;
      facts.push(item.probe.data.facts);
      if (item.probe.data.facts.duration_ms !== null) {
        durationMs += item.probe.data.facts.duration_ms;
        durationCount += 1;
      }
    } else if (item.probe.status === 'error') {
      failed += 1;
    }
    if (item.size !== null) {
      bytes += item.size;
      bytesCount += 1;
    }
  }

  return {
    files: items.length,
    ready,
    failed,
    durationMs: durationCount > 0 ? durationMs : null,
    durationPartial: durationCount < items.length,
    bytes: bytesCount > 0 ? bytes : null,
    bytesPartial: bytesCount < items.length,
    facts,
  };
}

export type CompressAdviceCode = 'high_gain' | 'moderate' | 'already_compact' | 'legacy_format';

export interface MediaCompressAssessment {
  bpp: number | null;
  advice: CompressAdviceCode | null;
  label: string | null;
}

const LEGACY_VIDEO_CODECS = new Set([
  'msvideo1',
  'rv30',
  'rv40',
  'wmv1',
  'wmv2',
  'wmv3',
  'mpeg1video',
  'mpeg2video',
  'flv1',
]);

/**
 * Evaluates compression headroom from real video bitrate/size, pixels, and fps
 * (`docs/ffmpeg-knowledge.md` §1.1) so folder batches give immediate guidance.
 */
export function assessMediaCompression(facts: MediaFacts): MediaCompressAssessment {
  const codec = facts.video_codec?.toLowerCase() ?? null;
  const w = facts.display_width ?? facts.width;
  const h = facts.display_height ?? facts.height;
  const fps = facts.fps ?? facts.avg_fps;

  let bps = facts.bitrate;
  if (bps === null && facts.size !== null && facts.duration_ms !== null && facts.duration_ms > 0) {
    bps = (facts.size * 8 * 1000) / facts.duration_ms;
  }

  const bpp =
    bps !== null && w !== null && h !== null && fps !== null && w > 0 && h > 0 && fps > 0
      ? bps / (w * h * fps)
      : null;

  if (codec !== null && LEGACY_VIDEO_CODECS.has(codec)) {
    return { bpp, advice: 'legacy_format', label: '老旧编码建议转码' };
  }
  if (bpp === null) {
    return { bpp: null, advice: null, label: null };
  }
  if (bpp > 0.1) {
    return { bpp, advice: 'high_gain', label: '高压缩空间' };
  }
  if (bpp >= 0.03) {
    return { bpp, advice: 'moderate', label: '常规可压缩' };
  }
  if (bpp < 0.015 && (codec === 'h264' || codec === 'hevc' || codec === 'av1')) {
    return { bpp, advice: 'already_compact', label: '已紧凑慎压' };
  }
  return { bpp, advice: 'moderate', label: '按需试编' };
}
