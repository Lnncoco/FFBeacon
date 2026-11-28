/**
 * Pure trial compiler (design.md §6, knowledge/encoder-matrix.md).
 *
 * `media facts + expanded params -> argv[] + compiled view + warnings`.
 * No process, no file system, no clock: the whole plan is unit-testable and the
 * stored `argv` reproduces the run exactly (except for the output path). The
 * executable comes from `compiled.ffmpeg_path`, never from `argv[0]`.
 *
 * This package intentionally duplicates the structural types from
 * `@ffbeacon/contract` (like `probe.ts` does) so it stays dependency-free; the
 * app validates the values against the contract before calling in.
 */

import {
  bitrateFlags,
  type CapabilitySnapshot,
  CONTAINER_VIDEO_CODECS,
  type Container,
  ENCODER_CATALOG,
  encoderCandidate,
  qualityFlags,
  type VideoCodec,
  type VideoSpeed,
} from './capabilities';

export const COMPILER_VERSION = 1;

export interface CompileFacts {
  duration_ms: number | null;
  width: number | null;
  height: number | null;
  display_width: number | null;
  display_height: number | null;
  rotation: 0 | 90 | 180 | 270 | null;
  sar: string | null;
  fps: number | null;
  avg_fps: number | null;
  vfr: boolean;
  pix_fmt: string | null;
  bit_depth: number | null;
  hdr: boolean;
  color: {
    primaries: string | null;
    transfer: string | null;
    matrix: string | null;
    range: string | null;
  };
  video_codec: string | null;
  audio: Array<{ codec: string | null }>;
  subtitle_count: number;
}

export type VideoResolution = 'source' | '720p' | '1080p' | '1440p' | '2160p';
export type PixelFormat = 'yuv420p' | 'yuv420p10le';

export interface CompileParams {
  video: {
    codec: VideoCodec;
    hwaccel: 'none' | 'nvenc' | 'qsv' | 'amf' | 'videotoolbox';
    quality: number | null;
    bitrate: number | null;
    speed: VideoSpeed;
    resolution: VideoResolution;
    fps: number | null;
    pixel_format: PixelFormat;
    advanced: {
      profile?: string;
      level?: string;
      tune?: string;
      gop?: number;
      bframes?: number;
      refs?: number;
    };
  };
  audio: {
    mode: 'encode' | 'copy' | 'none';
    codec: 'aac' | 'opus' | null;
    bitrate: number | null;
  };
  container: Container;
  faststart: boolean;
  subtitles: 'none' | 'copy';
  trim: { start_ms: number; end_ms: number | null };
}

export interface CompileWarning {
  code: string;
  message: string;
}

export interface CompiledView {
  encoder: string;
  quality_option: string | null;
  quality_value: number | null;
  speed_option: string | null;
  speed_value: string | null;
  filters: string[];
  derived_flags: string[];
  advanced_flags: string[];
  compiler_version: number;
  ffmpeg_path: string;
  ffmpeg_version: string | null;
  capability_digest: string | null;
}

export interface CompileError {
  code:
    | 'parameter_invalid'
    | 'hdr_unsupported'
    | 'container_incompatible'
    | 'encoder_missing'
    | 'filter_missing';
  message: string;
  hint: string;
  details: Record<string, unknown>;
}

export interface CompileInput {
  facts: CompileFacts;
  params: CompileParams;
  /** `media.path`; the service passes the authoritative source path. */
  sourcePath: string;
  /** Temporary trial artifact (`data/tmp/trials/<task_id>.<ext>`). */
  outputPath: string;
  ffmpegPath: string;
  ffmpegVersion: string | null;
  /** Verified `doctor` snapshot; absent for unit tests and uncached runtimes. */
  capabilities?: CapabilitySnapshot | null;
}

export type CompileResult =
  | {
      ok: true;
      argv: string[];
      compiled: CompiledView;
      warnings: CompileWarning[];
      /** Output duration after trim, used by the progress tracker. */
      duration_ms: number | null;
    }
  | { ok: false; error: CompileError };

const AUDIO_ENCODER: Record<'aac' | 'opus', string> = {
  aac: 'aac',
  opus: 'libopus',
};

const RESOLUTION_SHORT_SIDE: Record<Exclude<VideoResolution, 'source'>, number> = {
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2160p': 2160,
};

const CONTAINER_AUDIO_COPY_CODECS: Record<Container, readonly string[]> = {
  mp4: ['aac', 'mp3', 'ac3', 'eac3', 'alac'],
  mkv: ['aac', 'opus', 'vorbis', 'mp3', 'ac3', 'eac3', 'flac', 'alac', 'dts', 'truehd'],
  webm: ['opus', 'vorbis'],
};

const MUXER: Record<Container, string[]> = {
  mp4: ['-f', 'mp4'],
  mkv: ['-f', 'matroska'],
  webm: ['-f', 'webm'],
};

/** Output duration after trim; `null` when it cannot be derived. */
export function trimmedDurationMs(
  facts: Pick<CompileFacts, 'duration_ms'>,
  params: Pick<CompileParams, 'trim'>,
): number | null {
  const end = params.trim.end_ms ?? facts.duration_ms;
  if (end === null) {
    return null;
  }
  return Math.max(0, end - params.trim.start_ms);
}

export function compileTrial(input: CompileInput): CompileResult {
  const { facts, params } = input;

  if (facts.hdr) {
    return {
      ok: false,
      error: {
        code: 'hdr_unsupported',
        message: 'The source is HDR and this version cannot tone-map it.',
        hint: 'Convert the source to SDR first, then create trials from the SDR copy.',
        details: {
          transfer: facts.color.transfer,
          primaries: facts.color.primaries,
          matrix: facts.color.matrix,
        },
      },
    };
  }

  if (facts.video_codec === null || facts.width === null || facts.height === null) {
    return {
      ok: false,
      error: {
        code: 'parameter_invalid',
        message: 'The source has no usable video stream.',
        hint: 'Pick a source with a video stream, or probe it again.',
        details: { fields: [{ field: 'source', reason: 'no_video_stream' }] },
      },
    };
  }

  const capabilities = input.capabilities ?? null;
  const candidate = encoderCandidate(params.video.codec, params.video.hwaccel);
  if (!candidate) {
    const implementsHwaccel =
      params.video.hwaccel !== 'none' &&
      ENCODER_CATALOG.some((row) => row.hwaccel === params.video.hwaccel);
    return {
      ok: false,
      error: {
        code: 'encoder_missing',
        message:
          params.video.hwaccel !== 'none' && !implementsHwaccel
            ? `This FFBeacon build does not implement ${params.video.hwaccel} encoding yet.`
            : 'No encoder in this build matches the selected codec and hardware.',
        hint:
          params.video.hwaccel !== 'none' && !implementsHwaccel
            ? 'Choose video.hwaccel "none" to use the software encoder for this codec.'
            : 'Choose video.hwaccel "none", or run `ffbeacon doctor` to see what this ffmpeg supports.',
        details: { video_codec: params.video.codec, hwaccel: params.video.hwaccel },
      },
    };
  }
  // Only hardware is gated: a failed software verification must not lock the
  // software path for the cache TTL (design.md "capability" row).
  const encoderVerified = capabilities?.encoders[candidate.name] === true;
  if (!encoderVerified && params.video.hwaccel !== 'none') {
    return {
      ok: false,
      error: {
        code: 'encoder_missing',
        message: `The ${candidate.name} hardware encoder is not verified for this ffmpeg.`,
        hint: 'Run `ffbeacon doctor --refresh` and check the encoder row before using it.',
        details: {
          encoder: candidate.name,
          hwaccel: params.video.hwaccel,
          verified: false,
          capability_digest: capabilities?.digest ?? null,
        },
      },
    };
  }

  if (!CONTAINER_VIDEO_CODECS[params.container].includes(params.video.codec)) {
    return {
      ok: false,
      error: {
        code: 'container_incompatible',
        message: 'The selected video codec cannot be muxed into the selected container.',
        hint: 'Choose a compatible container or video codec.',
        details: { container: params.container, video_codec: params.video.codec },
      },
    };
  }

  if (params.subtitles === 'copy' && params.container !== 'mkv') {
    return {
      ok: false,
      error: {
        code: 'parameter_invalid',
        message: 'Subtitle copy is only supported with the mkv container.',
        hint: 'Set subtitles to "none", or use the mkv container.',
        details: { fields: [{ field: 'subtitles', reason: 'copy_requires_mkv' }] },
      },
    };
  }

  if (params.video.pixel_format === 'yuv420p10le' && params.video.codec === 'h264') {
    return {
      ok: false,
      error: {
        code: 'parameter_invalid',
        message: '10-bit output is not promised for the H.264 encoder.',
        hint: 'Use yuv420p, or choose hevc/av1/vp9 for 10-bit output.',
        details: {
          fields: [{ field: 'video.pixel_format', reason: 'codec_does_not_support_10bit' }],
        },
      },
    };
  }

  const firstAudioCodec = facts.audio[0]?.codec ?? null;
  if (params.audio.mode === 'copy' && firstAudioCodec !== null) {
    if (!CONTAINER_AUDIO_COPY_CODECS[params.container].includes(firstAudioCodec)) {
      return {
        ok: false,
        error: {
          code: 'container_incompatible',
          message: 'The source audio codec cannot be stream-copied into the selected container.',
          hint: 'Set audio.mode to "encode", or choose a compatible container.',
          details: { container: params.container, audio_codec: firstAudioCodec },
        },
      };
    }
  }

  const warnings: CompileWarning[] = [];
  const filters: string[] = [];

  // --- Geometry -----------------------------------------------------------
  const sar = parseSar(facts.sar);
  const nonSquarePixels = sar !== null && sar.numerator !== sar.denominator;
  const oddPixels = facts.width % 2 === 1 || facts.height % 2 === 1;
  if (nonSquarePixels || oddPixels) {
    // Normalise to square, even pixels before any short-side scaling so the
    // output keeps the display aspect ratio.
    filters.push('scale=trunc(iw*sar/2)*2:-2', 'setsar=1');
    warnings.push({
      code: 'dimensions_adjusted',
      message:
        'The source has odd dimensions or non-square pixels; it is normalised to square even pixels.',
    });
  }

  const resolution = params.video.resolution;
  if (resolution !== 'source') {
    const displayWidth = facts.display_width;
    const displayHeight = facts.display_height;
    if (displayWidth === null || displayHeight === null) {
      return {
        ok: false,
        error: {
          code: 'parameter_invalid',
          message:
            'The source dimensions are unknown, so the requested resolution cannot be applied.',
          hint: 'Probe the source again, or use resolution "source".',
          details: { fields: [{ field: 'video.resolution', reason: 'source_dimensions_unknown' }] },
        },
      };
    }
    const target = RESOLUTION_SHORT_SIDE[resolution];
    const shortSide = Math.min(displayWidth, displayHeight);
    if (shortSide > target) {
      if (displayHeight > displayWidth) {
        filters.push(`scale=-2:${target}`);
      } else if (displayWidth > displayHeight) {
        filters.push(`scale=${target}:-2`);
      } else {
        filters.push(`scale=${target}:${target}`);
      }
    }
  }

  // --- Frame rate ---------------------------------------------------------
  let fps = params.video.fps;
  if (params.video.fps === null && facts.vfr) {
    fps = facts.avg_fps;
    warnings.push({
      code: 'vfr_converted',
      message:
        fps === null
          ? 'The source is variable frame rate and reports no average frame rate; timing is left to the encoder.'
          : `The source is variable frame rate; encoding at ${formatNumber(fps)} fps constant.`,
    });
  }
  if (fps !== null) {
    filters.push(`fps=${formatNumber(fps)}`);
  }

  if (capabilities !== null) {
    for (const filter of filters) {
      const name = filter.split('=')[0] ?? filter;
      if (capabilities.filters[name] === false) {
        return {
          ok: false,
          error: {
            code: 'filter_missing',
            message: `The ${name} filter is missing from this ffmpeg build.`,
            hint: 'Install a full ffmpeg build, then run `ffbeacon doctor --refresh`.',
            details: {
              filter: name,
              capability_digest: capabilities.digest,
            },
          },
        };
      }
    }
  }

  // --- Pixel format -------------------------------------------------------
  if (
    params.video.pixel_format === 'yuv420p' &&
    ((facts.bit_depth ?? 8) > 8 || (facts.pix_fmt ?? '').includes('422'))
  ) {
    warnings.push({
      code: 'bit_depth_reduced',
      message: 'The source is 10-bit or 4:2:2; the output is converted to 8-bit yuv420p.',
    });
  }

  // --- Audio / subtitles source features ----------------------------------
  const audioMode = params.audio.mode;
  if (audioMode !== 'none') {
    if (facts.audio.length === 0) {
      warnings.push({
        code: 'audio_missing',
        message: 'The source has no audio stream; the trial output has no audio.',
      });
    } else if (facts.audio.length > 1) {
      warnings.push({
        code: 'audio_tracks_dropped',
        message: 'Only the first audio track is kept.',
      });
    }
  }
  if (params.subtitles === 'none' && facts.subtitle_count > 0) {
    warnings.push({
      code: 'subtitles_dropped',
      message:
        'Subtitle tracks are dropped; use subtitles "copy" with the mkv container to keep them.',
    });
  }

  // --- Codec flags --------------------------------------------------------
  const plan = candidate;
  const quality = params.video.quality;
  const bitrate = params.video.bitrate;
  const derived: string[] = [];
  const codecFlags: string[] = [];
  let qualityOption: string | null = null;

  if (quality !== null) {
    qualityOption = plan.qualityOption;
    const built = qualityFlags(plan, quality);
    codecFlags.push(...built.flags);
    derived.push(...built.derived);
  } else if (bitrate !== null) {
    const built = bitrateFlags(plan, bitrate);
    codecFlags.push(...built);
    derived.push(...built);
  }

  const speedValue = plan.speed[params.video.speed];
  codecFlags.push(plan.speedOption, speedValue);
  const speedExtras = plan.speedExtras?.[params.video.speed];
  if (speedExtras !== undefined) {
    codecFlags.push(...speedExtras);
    derived.push(...speedExtras);
  }

  const advancedFlags = advancedToFlags(params.video.advanced);

  const audioFlags: string[] = [];
  if (audioMode === 'none') {
    audioFlags.push('-an');
    derived.push('-an');
  } else if (audioMode === 'copy') {
    audioFlags.push('-c:a', 'copy');
  } else {
    const codec = params.audio.codec ?? 'aac';
    audioFlags.push('-c:a', AUDIO_ENCODER[codec]);
    if (params.audio.bitrate !== null) {
      audioFlags.push('-b:a', String(params.audio.bitrate));
    }
    audioFlags.push('-ac', '2');
    derived.push('-ac', '2');
  }

  const subtitleFlags: string[] = params.subtitles === 'copy' ? ['-c:s', 'copy'] : ['-sn'];
  if (params.subtitles === 'none') {
    derived.push('-sn');
  }

  const muxerFlags = [...MUXER[params.container]];
  derived.push(...muxerFlags);
  if (params.container === 'mp4' && params.faststart) {
    muxerFlags.push('-movflags', '+faststart');
    derived.push('-movflags', '+faststart');
  }

  const pixFmtFlags = ['-pix_fmt', params.video.pixel_format];
  derived.unshift(...pixFmtFlags);

  // --- argv ---------------------------------------------------------------
  // The executable is not part of the stored argv: the runner spawns
  // `[ffmpegPath, ...argv]`, so the plan stays the same when ffmpeg moves.
  const argv: string[] = ['-hide_banner', '-nostdin', '-y'];
  if (params.trim.start_ms > 0) {
    argv.push('-ss', formatSeconds(params.trim.start_ms));
  }
  argv.push('-i', input.sourcePath);
  const durationMs = trimmedDurationMs(facts, params);
  if (params.trim.end_ms !== null && durationMs !== null) {
    argv.push('-t', formatSeconds(durationMs));
  }

  // Stream selection: first video, first audio, and (only for mkv copy) subs.
  argv.push('-map', '0:v:0');
  if (audioMode !== 'none' && facts.audio.length > 0) {
    argv.push('-map', '0:a:0');
  }
  if (params.subtitles === 'copy') {
    argv.push('-map', '0:s?');
  }

  if (filters.length > 0) {
    argv.push('-vf', filters.join(','));
  }
  argv.push('-c:v', plan.name, ...codecFlags, ...advancedFlags, ...pixFmtFlags);
  argv.push(...audioFlags, ...subtitleFlags, ...muxerFlags);
  // `-progress pipe:1` makes the runner parse key=value progress blocks from
  // stdout; `-nostats` keeps plain `stats` lines out of that stream.
  argv.push('-progress', 'pipe:1', '-nostats');
  argv.push(input.outputPath);

  const compiled: CompiledView = {
    encoder: plan.name,
    quality_option: qualityOption,
    quality_value: quality,
    speed_option: plan.speedOption,
    speed_value: speedValue,
    filters,
    derived_flags: derived,
    advanced_flags: advancedFlags,
    compiler_version: COMPILER_VERSION,
    ffmpeg_path: input.ffmpegPath,
    ffmpeg_version: input.ffmpegVersion,
    capability_digest: capabilities?.digest ?? null,
  };

  return { ok: true, argv, compiled, warnings, duration_ms: durationMs };
}

function advancedToFlags(advanced: CompileParams['video']['advanced']): string[] {
  const flags: string[] = [];
  if (advanced.profile !== undefined) {
    flags.push('-profile:v', advanced.profile);
  }
  if (advanced.level !== undefined) {
    flags.push('-level:v', advanced.level);
  }
  if (advanced.tune !== undefined) {
    flags.push('-tune', advanced.tune);
  }
  if (advanced.gop !== undefined) {
    flags.push('-g', String(advanced.gop));
  }
  if (advanced.bframes !== undefined) {
    flags.push('-bf', String(advanced.bframes));
  }
  if (advanced.refs !== undefined) {
    flags.push('-refs', String(advanced.refs));
  }
  return flags;
}

export interface SarRatio {
  numerator: number;
  denominator: number;
}

export function parseSar(value: string | null | undefined): SarRatio | null {
  if (!value) {
    return null;
  }
  const match = value.match(/^(\d+)\s*:\s*(\d+)$/);
  if (!match) {
    return null;
  }
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  if (!Number.isInteger(numerator) || !Number.isInteger(denominator) || denominator === 0) {
    return null;
  }
  return { numerator, denominator };
}

/** Shortest decimal with at most three places: 29.97, 1.5, 23.976. */
export function formatNumber(value: number): string {
  return String(Number(value.toFixed(3)));
}

export function formatSeconds(ms: number): string {
  return formatNumber(Number((ms / 1000).toFixed(3)));
}
