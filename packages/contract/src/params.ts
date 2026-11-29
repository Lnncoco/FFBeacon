import { z } from 'zod';
import { PARAMS_CONTRACT } from './constants';

/**
 * `--params` contract (docs/spec.md §4).
 *
 * Two shapes live here:
 * - `paramsInputSchema` — what a caller may send: every field optional, unknown
 *   keys rejected.
 * - `expandedParamsSchema` — what the server stores in `params_json` and hashes:
 *   every field present, defaults applied.
 *
 * Expansion also owns the cross-field rules; the compiler may only iterate over
 * values that survived this step.
 */

export const videoCodecSchema = z.enum(['h264', 'hevc', 'av1', 'vp9']);
export type VideoCodec = z.infer<typeof videoCodecSchema>;

/** `copy` remuxes the source video stream untouched (docs/spec.md §4.2). */
export const videoModeSchema = z.enum(['encode', 'copy']);
export type VideoMode = z.infer<typeof videoModeSchema>;

export const videoHwaccelSchema = z.enum(['none', 'nvenc', 'qsv', 'amf', 'videotoolbox']);
export type VideoHwaccel = z.infer<typeof videoHwaccelSchema>;

export const videoSpeedSchema = z.enum(['fastest', 'fast', 'medium', 'slow', 'slowest']);
export type VideoSpeed = z.infer<typeof videoSpeedSchema>;

export const videoResolutionSchema = z.enum(['source', '720p', '1080p', '1440p', '2160p']);
export type VideoResolution = z.infer<typeof videoResolutionSchema>;

export const videoPixelFormatSchema = z.enum(['yuv420p', 'yuv420p10le']);
export type VideoPixelFormat = z.infer<typeof videoPixelFormatSchema>;

/** HDR tone-mapping selection; only HDR sources are affected (docs/spec.md §4.3). */
export const videoTonemapSchema = z.enum(['auto', 'none', 'bt2390', 'hable']);
export type VideoTonemap = z.infer<typeof videoTonemapSchema>;

export const audioModeSchema = z.enum(['encode', 'copy', 'none']);
export type AudioMode = z.infer<typeof audioModeSchema>;

/** Channel layout for re-encoding; `source` keeps the source layout. */
export const audioChannelsSchema = z.enum(['source', 'mono', 'stereo']);
export type AudioChannels = z.infer<typeof audioChannelsSchema>;

export const audioCodecSchema = z.enum(['aac', 'opus']);
export type AudioCodec = z.infer<typeof audioCodecSchema>;

export const paramsContainerSchema = z.enum(['mp4', 'mkv', 'webm']);
export type ParamsContainer = z.infer<typeof paramsContainerSchema>;

export const subtitlesModeSchema = z.enum(['none', 'copy']);
export type SubtitlesMode = z.infer<typeof subtitlesModeSchema>;

/** Per-encoder quality defaults and ceilings (docs/knowledge/encoder-matrix.md). */
export const QUALITY_DEFAULT: Record<VideoCodec, number> = {
  h264: 23,
  hevc: 28,
  av1: 35,
  vp9: 32,
};
export const QUALITY_MAX: Record<VideoCodec, number> = {
  h264: 51,
  hevc: 51,
  av1: 63,
  vp9: 63,
};

/**
 * Encoder profile names each `-profile:v` target actually accepts. The UI
 * offers these per codec, and expansion rejects anything else because an
 * unknown name only fails later inside ffmpeg (e.g. x265 rejects `high`).
 */
export const VIDEO_PROFILE_BY_CODEC: Record<VideoCodec, readonly string[]> = {
  h264: ['baseline', 'main', 'high', 'high10', 'high422', 'high444'],
  hevc: [
    'main',
    'main10',
    'mainstillpicture',
    'msp',
    'main-intra',
    'main10-intra',
    'main444-8',
    'main444-intra',
    'main444-stillpicture',
    'main422-10',
    'main422-10-intra',
    'main444-10',
    'main444-10-intra',
    'main12',
    'main12-intra',
    'main422-12',
    'main422-12-intra',
    'main444-12',
    'main444-12-intra',
    'main444-16-intra',
    'main444-16-stillpicture',
  ],
  av1: ['main', 'high', 'professional'],
  vp9: ['0', '1', '2', '3'],
};

/** Short-side pixel target; `source` keeps the source geometry. */
export const RESOLUTION_SHORT_SIDE: Record<Exclude<VideoResolution, 'source'>, number> = {
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2160p': 2160,
};

/** Video codecs each container can mux (encoder-matrix.md §4). */
export const CONTAINER_VIDEO_CODECS: Record<ParamsContainer, readonly VideoCodec[]> = {
  mp4: ['h264', 'hevc', 'av1'],
  mkv: ['h264', 'hevc', 'av1', 'vp9'],
  webm: ['vp9', 'av1'],
};

/** Audio codecs each container accepts when re-encoding. */
export const CONTAINER_AUDIO_CODECS: Record<ParamsContainer, readonly AudioCodec[]> = {
  mp4: ['aac'],
  mkv: ['aac', 'opus'],
  webm: ['opus'],
};

/** Source audio codecs that may be stream-copied into each container. */
export const CONTAINER_AUDIO_COPY_CODECS: Record<ParamsContainer, readonly string[]> = {
  mp4: ['aac', 'mp3', 'ac3', 'eac3', 'alac'],
  mkv: ['aac', 'opus', 'vorbis', 'mp3', 'ac3', 'eac3', 'flac', 'alac', 'dts', 'truehd'],
  webm: ['opus', 'vorbis'],
};

/** Container file extension used for temporary trial artifacts. */
export const CONTAINER_EXTENSION: Record<ParamsContainer, string> = {
  mp4: 'mp4',
  mkv: 'mkv',
  webm: 'webm',
};

/** The only advanced keys the contract exposes (encoder-matrix.md §6). */
export const videoAdvancedSchema = z.strictObject({
  profile: z.string().min(1).max(32).optional(),
  level: z.string().min(1).max(32).optional(),
  tune: z.string().min(1).max(32).optional(),
  gop: z.number().int().positive().max(100_000).optional(),
  bframes: z.number().int().nonnegative().max(16).optional(),
  refs: z.number().int().positive().max(16).optional(),
});
export type VideoAdvanced = z.infer<typeof videoAdvancedSchema>;

export const videoParamsInputSchema = z.strictObject({
  mode: videoModeSchema.optional(),
  codec: videoCodecSchema.optional(),
  hwaccel: videoHwaccelSchema.optional(),
  quality: z.number().int().min(0).max(63).nullable().optional(),
  bitrate: z.number().int().min(1000).max(1_000_000_000).nullable().optional(),
  speed: videoSpeedSchema.optional(),
  resolution: videoResolutionSchema.optional(),
  fps: z.number().min(0.1).max(240).nullable().optional(),
  pixel_format: videoPixelFormatSchema.optional(),
  tonemap: videoTonemapSchema.optional(),
  advanced: videoAdvancedSchema.optional(),
});
export type VideoParamsInput = z.infer<typeof videoParamsInputSchema>;

export const audioParamsInputSchema = z.strictObject({
  mode: audioModeSchema.optional(),
  codec: audioCodecSchema.nullable().optional(),
  bitrate: z.number().int().min(1000).max(1_000_000).nullable().optional(),
  /** Re-encode only: `source` keeps the layout, mono/stereo force it. */
  channels: audioChannelsSchema.optional(),
  /** Re-encode only; null follows the source sample rate. */
  sample_rate: z.number().int().min(8000).max(192_000).nullable().optional(),
  /** 0-based index among audio streams; null keeps the first track. */
  track: z.number().int().min(0).max(63).nullable().optional(),
});
export type AudioParamsInput = z.infer<typeof audioParamsInputSchema>;

export const trimParamsInputSchema = z.strictObject({
  start_ms: z.number().int().nonnegative().max(86_400_000).optional(),
  end_ms: z.number().int().nonnegative().max(86_400_000).nullable().optional(),
});
export type TrimParamsInput = z.infer<typeof trimParamsInputSchema>;

/** What a caller sends. Unknown keys are rejected at every level. */
export const paramsInputSchema = z.strictObject({
  video: videoParamsInputSchema.optional(),
  audio: audioParamsInputSchema.optional(),
  container: paramsContainerSchema.optional(),
  faststart: z.boolean().optional(),
  subtitles: subtitlesModeSchema.optional(),
  trim: trimParamsInputSchema.optional(),
  target_size_mb: z.number().min(1).max(102_400).nullable().optional(),
});
export type ParamsInput = z.infer<typeof paramsInputSchema>;

export const expandedVideoParamsSchema = z.strictObject({
  mode: videoModeSchema,
  codec: videoCodecSchema,
  hwaccel: videoHwaccelSchema,
  quality: z.number().int().nullable(),
  bitrate: z.number().int().nullable(),
  speed: videoSpeedSchema,
  resolution: videoResolutionSchema,
  fps: z.number().nullable(),
  pixel_format: videoPixelFormatSchema,
  tonemap: videoTonemapSchema,
  advanced: videoAdvancedSchema,
});
export type ExpandedVideoParams = z.infer<typeof expandedVideoParamsSchema>;

export const expandedAudioParamsSchema = z.strictObject({
  mode: audioModeSchema,
  codec: audioCodecSchema.nullable(),
  bitrate: z.number().int().nullable(),
  channels: audioChannelsSchema,
  sample_rate: z.number().int().nullable(),
  track: z.number().int().nullable(),
});
export type ExpandedAudioParams = z.infer<typeof expandedAudioParamsSchema>;

export const expandedParamsSchema = z.strictObject({
  video: expandedVideoParamsSchema,
  audio: expandedAudioParamsSchema,
  container: paramsContainerSchema,
  faststart: z.boolean(),
  subtitles: subtitlesModeSchema,
  trim: z.strictObject({
    start_ms: z.number().int().nonnegative(),
    end_ms: z.number().int().nullable(),
  }),
  target_size_mb: z.number().min(1).max(102_400).nullable(),
});
export type ExpandedParams = z.infer<typeof expandedParamsSchema>;

export interface ParamsFieldIssue {
  field: string;
  reason: string;
  /** The rejected bound for below_minimum / above_maximum; display-only. */
  limit?: number;
}

export interface ParamsContext {
  /** Source duration; enables the `end_ms <= duration` rule. */
  duration_ms?: number | null;
  /** First source audio track bitrate in kbps; feeds target-size reachability. */
  source_audio_bitrate_kbps?: number | null;
}

export type ExpandParamsResult =
  | { ok: true; params: ExpandedParams }
  | { ok: false; fields: ParamsFieldIssue[]; hint?: string };

/**
 * Shape-only issues for an input object, without applying cross-field rules.
 * The UI uses this to annotate a pasted suggestion before running `expandParams`.
 */
export function paramsInputIssues(value: unknown): ParamsFieldIssue[] {
  const parsed = paramsInputSchema.safeParse(value ?? {});
  return parsed.success ? [] : zodParamsFields(parsed.error);
}

export const DEFAULT_PARAMS: ExpandedParams = {
  video: {
    mode: 'encode',
    codec: 'h264',
    hwaccel: 'none',
    quality: QUALITY_DEFAULT.h264,
    bitrate: null,
    speed: 'medium',
    resolution: 'source',
    fps: null,
    pixel_format: 'yuv420p',
    tonemap: 'auto',
    advanced: {},
  },
  audio: {
    mode: 'encode',
    codec: 'aac',
    bitrate: 128000,
    channels: 'stereo',
    sample_rate: null,
    track: null,
  },
  container: 'mp4',
  faststart: true,
  subtitles: 'none',
  trim: { start_ms: 0, end_ms: null },
  target_size_mb: null,
};

/**
 * Applies defaults and cross-field rules. Returns every problem at once so the
 * caller can answer with one `parameter_invalid` listing all fields.
 */
export function expandParams(input: unknown, context: ParamsContext = {}): ExpandParamsResult {
  const parsed = paramsInputSchema.safeParse(input ?? {});
  if (!parsed.success) {
    return { ok: false, fields: zodParamsFields(parsed.error) };
  }
  const value = parsed.data;
  const fields: ParamsFieldIssue[] = [];
  let hint: string | undefined;

  const video = value.video ?? {};
  const audio = value.audio ?? {};
  const trim = value.trim ?? {};

  const codec: VideoCodec = video.codec ?? DEFAULT_PARAMS.video.codec;
  const videoMode: VideoMode = video.mode ?? 'encode';
  const copyMode = videoMode === 'copy';
  const bitrate = video.bitrate ?? null;
  const targetSize = value.target_size_mb ?? null;
  // docs/spec.md §4.2: at most one of quality / bitrate / target_size_mb is
  // set; when all are empty the encoder default quality applies. A target
  // size overrides quality entirely (ffmpeg.md §6.3: no CRF mapping).
  const qualityRequested = video.quality !== undefined && video.quality !== null;
  const explicitQuality: number | null = video.quality ?? null;
  let quality: number | null;
  if (copyMode) {
    // Copy keeps the source stream as-is: rate control, geometry and filters
    // do not apply and would otherwise imply a re-encode.
    quality = null;
    if (qualityRequested) {
      fields.push({ field: 'video.quality', reason: 'not_applicable_when_copy' });
    }
    if (bitrate !== null) {
      fields.push({ field: 'video.bitrate', reason: 'not_applicable_when_copy' });
    }
    if (targetSize !== null) {
      fields.push({ field: 'target_size_mb', reason: 'not_applicable_when_copy' });
    }
    if ((video.resolution ?? 'source') !== 'source') {
      fields.push({ field: 'video.resolution', reason: 'not_applicable_when_copy' });
    }
    if (video.fps !== undefined && video.fps !== null) {
      fields.push({ field: 'video.fps', reason: 'not_applicable_when_copy' });
    }
    if (video.advanced !== undefined && Object.keys(video.advanced).length > 0) {
      fields.push({ field: 'video.advanced', reason: 'not_applicable_when_copy' });
    }
    if (video.tonemap !== undefined && video.tonemap !== 'auto' && video.tonemap !== 'none') {
      fields.push({ field: 'video.tonemap', reason: 'not_applicable_when_copy' });
    }
    if (video.pixel_format === 'yuv420p10le') {
      fields.push({ field: 'video.pixel_format', reason: 'not_applicable_when_copy' });
    }
  } else if (targetSize !== null) {
    quality = null;
    if (qualityRequested) {
      fields.push({ field: 'video.quality', reason: 'exclusive_with_target_size' });
    }
    if (bitrate !== null) {
      fields.push({ field: 'video.bitrate', reason: 'exclusive_with_target_size' });
    }
  } else if (qualityRequested && bitrate !== null) {
    quality = explicitQuality;
    fields.push({ field: 'video.quality', reason: 'quality_and_bitrate_exclusive' });
  } else if (qualityRequested) {
    quality = explicitQuality;
  } else {
    // A caller who chooses bitrate must not also receive the codec's default
    // quality; omission of quality is what selects the codec default.
    quality = bitrate === null ? QUALITY_DEFAULT[codec] : null;
  }
  if (!copyMode && quality !== null && quality > QUALITY_MAX[codec]) {
    fields.push({ field: 'video.quality', reason: `above_${QUALITY_MAX[codec]}_for_${codec}` });
  }

  const pixelFormat = video.pixel_format ?? DEFAULT_PARAMS.video.pixel_format;
  if (!copyMode && pixelFormat === 'yuv420p10le' && codec === 'h264') {
    // libx264 10-bit depends on the build; encoder-matrix.md does not promise it.
    fields.push({ field: 'video.pixel_format', reason: 'codec_does_not_support_10bit' });
  }

  const advanced = video.advanced ?? {};
  if (!copyMode && advanced.tune !== undefined && codec !== 'h264' && codec !== 'hevc') {
    fields.push({ field: 'video.advanced.tune', reason: 'tune_requires_h264_or_hevc' });
  }
  if (
    !copyMode &&
    advanced.profile !== undefined &&
    !VIDEO_PROFILE_BY_CODEC[codec].includes(advanced.profile)
  ) {
    fields.push({ field: 'video.advanced.profile', reason: `not_supported_by_${codec}` });
    hint ??= `Profile for ${codec}: ${VIDEO_PROFILE_BY_CODEC[codec].slice(0, 6).join(', ')}${VIDEO_PROFILE_BY_CODEC[codec].length > 6 ? ', …' : ''}.`;
  }

  const container = value.container ?? DEFAULT_PARAMS.container;
  if (!copyMode && !CONTAINER_VIDEO_CODECS[container].includes(codec)) {
    fields.push({ field: 'container', reason: `incompatible_with_${codec}` });
  }

  const audioMode = audio.mode ?? DEFAULT_PARAMS.audio.mode;
  const audioChannels: AudioChannels = audio.channels ?? DEFAULT_PARAMS.audio.channels;
  const audioSampleRate = audio.sample_rate ?? null;
  const audioTrack = audio.track ?? null;
  let audioCodec: AudioCodec | null;
  let audioBitrate: number | null;
  if (audioMode === 'encode') {
    audioCodec = audio.codec === undefined ? DEFAULT_PARAMS.audio.codec : audio.codec;
    audioBitrate = audio.bitrate === undefined ? DEFAULT_PARAMS.audio.bitrate : audio.bitrate;
    if (audioCodec === null) {
      fields.push({ field: 'audio.codec', reason: 'required_when_mode_encode' });
    } else if (!CONTAINER_AUDIO_CODECS[container].includes(audioCodec)) {
      fields.push({ field: 'audio.codec', reason: `incompatible_with_${container}` });
    }
  } else {
    audioCodec = audio.codec ?? null;
    audioBitrate = audio.bitrate ?? null;
    if (audioCodec !== null) {
      fields.push({ field: 'audio.codec', reason: 'must_be_null_for_copy_or_none' });
    }
    if (audio.channels !== undefined) {
      fields.push({ field: 'audio.channels', reason: 'not_applicable_when_not_encode' });
    }
    if (audio.sample_rate !== undefined && audio.sample_rate !== null) {
      fields.push({ field: 'audio.sample_rate', reason: 'not_applicable_when_not_encode' });
    }
    if (audioTrack !== null && audioMode === 'none') {
      fields.push({ field: 'audio.track', reason: 'not_applicable_when_audio_none' });
    }
    if (audioBitrate !== null) {
      fields.push({ field: 'audio.bitrate', reason: 'must_be_null_for_copy_or_none' });
    }
  }

  const subtitles = value.subtitles ?? DEFAULT_PARAMS.subtitles;
  if (subtitles === 'copy' && container !== 'mkv') {
    // interface.md §5.6: mp4 subtitle compatibility is not promised in V1.
    fields.push({ field: 'subtitles', reason: 'copy_requires_mkv' });
  }

  if (!copyMode && targetSize !== null) {
    const durationS =
      typeof context.duration_ms === 'number' && context.duration_ms > 0
        ? context.duration_ms / 1000
        : null;
    if (durationS !== null) {
      const audioKbps =
        audioMode === 'encode'
          ? (audioBitrate ?? 0) / 1000
          : audioMode === 'copy'
            ? (context.source_audio_bitrate_kbps ?? 0)
            : 0;
      const videoKbps = ((targetSize * 8192) / durationS) * 0.99 - audioKbps;
      if (videoKbps <= 0) {
        fields.push({ field: 'target_size_mb', reason: 'target_too_small' });
        hint ??=
          'The target size is too small for this duration and audio rate; raise target_size_mb or trim the source.';
      } else if (videoKbps > 1_000_000) {
        fields.push({ field: 'target_size_mb', reason: 'target_too_large' });
        hint ??=
          'The derived video bitrate exceeds what the bitrate field accepts; lower target_size_mb.';
      }
    }
  }

  const startMs = trim.start_ms ?? 0;
  const endMs = trim.end_ms ?? null;
  if (endMs !== null && endMs <= startMs) {
    fields.push({ field: 'trim.end_ms', reason: 'end_not_after_start' });
  } else if (
    endMs !== null &&
    typeof context.duration_ms === 'number' &&
    context.duration_ms > 0 &&
    endMs > context.duration_ms
  ) {
    fields.push({ field: 'trim.end_ms', reason: 'end_exceeds_source_duration' });
  }

  if (fields.length > 0) {
    return hint === undefined ? { ok: false, fields } : { ok: false, fields, hint };
  }

  return {
    ok: true,
    params: {
      video: {
        mode: videoMode,
        codec,
        hwaccel: video.hwaccel ?? 'none',
        quality,
        bitrate,
        speed: video.speed ?? DEFAULT_PARAMS.video.speed,
        resolution: copyMode ? 'source' : (video.resolution ?? DEFAULT_PARAMS.video.resolution),
        fps: copyMode ? null : (video.fps ?? null),
        pixel_format: pixelFormat,
        tonemap: video.tonemap ?? DEFAULT_PARAMS.video.tonemap,
        advanced,
      },
      audio: {
        mode: audioMode,
        codec: audioCodec,
        bitrate: audioBitrate,
        channels: audioChannels,
        sample_rate: audioSampleRate,
        track: audioTrack,
      },
      container,
      faststart: value.faststart ?? DEFAULT_PARAMS.faststart,
      subtitles,
      trim: { start_ms: startMs, end_ms: endMs },
      target_size_mb: targetSize,
    },
  };
}

function zodParamsFields(error: { issues: readonly unknown[] }): ParamsFieldIssue[] {
  const fields: ParamsFieldIssue[] = [];
  for (const raw of error.issues) {
    const issue = raw as {
      code: string;
      path?: Array<string | number | symbol>;
      keys?: string[];
      message?: string;
      minimum?: number;
      maximum?: number;
    };
    const path = (issue.path ?? []).map(String).join('.');
    if (issue.code === 'unrecognized_keys' && Array.isArray(issue.keys)) {
      for (const key of issue.keys) {
        fields.push({ field: path === '' ? key : `${path}.${key}`, reason: 'unknown_key' });
      }
      continue;
    }
    const field = path === '' ? 'params' : path;
    const limit = issue.code === 'too_small' ? issue.minimum : issue.maximum;
    fields.push(
      limit === undefined || typeof limit !== 'number'
        ? { field, reason: reasonFor(issue.code) }
        : { field, reason: reasonFor(issue.code), limit },
    );
  }
  return fields;
}

function reasonFor(code: string): string {
  switch (code) {
    case 'invalid_type':
      return 'wrong_type';
    case 'invalid_value':
    case 'invalid_enum_value':
      return 'not_allowed';
    case 'too_small':
      return 'below_minimum';
    case 'too_big':
      return 'above_maximum';
    case 'invalid_format':
      return 'bad_format';
    default:
      return code;
  }
}

/**
 * Canonical JSON with sorted keys at every level. Numbers use the shortest
 * round-trip form JavaScript already produces; `-0` is folded to `0`.
 */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('canonical JSON cannot represent a non-finite number');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const parts = keys.map((key) => `${JSON.stringify(key)}:${canonicalStringify(record[key])}`);
    return `{${parts.join(',')}}`;
  }
  throw new TypeError(`canonical JSON cannot represent ${typeof value}`);
}

/** The exact byte string `params_hash` is computed over. */
export function canonicalParamsJson(params: ExpandedParams): string {
  return canonicalStringify({ ...params, params_contract: PARAMS_CONTRACT });
}

/** The one tolerance for "hit the target size" (docs/spec.md §4.5). */
export const TARGET_SIZE_TOLERANCE_RATIO = 0.05;

/** |output − target| / target, with the target expressed in MB. */
export function targetSizeDeviation(outputBytes: number, targetMb: number): number {
  const targetBytes = targetMb * 1024 * 1024;
  return Math.abs(outputBytes - targetBytes) / targetBytes;
}

const CODEC_LABEL: Record<VideoCodec, string> = {
  h264: 'H.264',
  hevc: 'H.265',
  av1: 'AV1',
  vp9: 'VP9',
};

function trimNumber(value: number): string {
  return String(Number(value.toFixed(2)));
}

/**
 * The one human/AI-facing phrase for a task's compression settings
 * (docs/spec.md §3.11): `H.264 · CRF 23`, `H.265 · 目标 500MB`,
 * `H.264 · 码率 8M`. Derived from stored params at read time so legacy rows and
 * hand-written JSON produce the same phrase as freshly expanded ones.
 */
export function paramsLabel(input: unknown): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  const video =
    typeof record.video === 'object' && record.video !== null && !Array.isArray(record.video)
      ? (record.video as Record<string, unknown>)
      : {};
  const codec =
    typeof video.codec === 'string' && Object.hasOwn(CODEC_LABEL, video.codec)
      ? CODEC_LABEL[video.codec as VideoCodec]
      : null;
  const targetSize =
    typeof record.target_size_mb === 'number' && Number.isFinite(record.target_size_mb)
      ? record.target_size_mb
      : null;
  const quality =
    typeof video.quality === 'number' && Number.isFinite(video.quality) ? video.quality : null;
  const bitrate =
    typeof video.bitrate === 'number' && Number.isFinite(video.bitrate) ? video.bitrate : null;
  const container = typeof record.container === 'string' ? record.container.toUpperCase() : null;

  // A copy row keeps its source stream: naming a target codec would mislead.
  if (video.mode === 'copy') {
    return container === null ? '直通复制' : `直通 · ${container}`;
  }

  let mode: string;
  if (targetSize !== null) {
    mode = `目标 ${trimNumber(targetSize)}MB`;
  } else if (quality !== null) {
    mode = `CRF ${quality}`;
  } else if (bitrate !== null) {
    mode =
      bitrate < 1_000_000
        ? `码率 ${trimNumber(bitrate / 1000)}k`
        : `码率 ${trimNumber(bitrate / 1_000_000)}M`;
  } else {
    // No rate-control field: the encoder's default quality applies (§4.2).
    mode = '默认画质';
  }
  return codec === null ? mode : `${codec} · ${mode}`;
}
