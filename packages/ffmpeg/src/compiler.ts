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

export const COMPILER_VERSION = 4;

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
  audio: Array<{ codec: string | null; bitrate: number | null }>;
  subtitle_count: number;
}

export type VideoResolution = 'source' | '720p' | '1080p' | '1440p' | '2160p';
export type PixelFormat = 'yuv420p' | 'yuv420p10le';
export type VideoTonemap = 'auto' | 'none' | 'bt2390' | 'hable';

export interface CompileParams {
  video: {
    mode: 'encode' | 'copy';
    codec: VideoCodec;
    hwaccel: 'none' | 'nvenc' | 'qsv' | 'amf' | 'videotoolbox';
    quality: number | null;
    bitrate: number | null;
    speed: VideoSpeed;
    resolution: VideoResolution;
    fps: number | null;
    pixel_format: PixelFormat;
    tonemap: VideoTonemap;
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
    channels: 'source' | 'mono' | 'stereo';
    sample_rate: number | null;
    track: number | null;
  };
  container: Container;
  faststart: boolean;
  subtitles: 'none' | 'copy';
  trim: { start_ms: number; end_ms: number | null };
  /** Top-level target size; overrides quality/bitrate (docs/spec.md §4.5). */
  target_size_mb: number | null;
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
  /** Prefix for `-passlogfile` (`data/tmp/<task_id>`); null disables two-pass. */
  passlogBase?: string | null;
}

export interface TwoPassPlan {
  /** The `-pass 1` analysis run; its output is discarded (`-f null -`). */
  argv: string[];
  /** The `-passlogfile` prefix; the runner deletes `<prefix>-0.log*` after. */
  passlog_prefix: string;
}

export type CompileResult =
  | {
      ok: true;
      /** The final encoding run; for two-pass this is the `-pass 2` run. */
      argv: string[];
      compiled: CompiledView;
      warnings: CompileWarning[];
      /** Output duration after trim, used by the progress tracker. */
      duration_ms: number | null;
      /** Present when the target size compiled a two-pass plan (§6.2). */
      pass1?: TwoPassPlan;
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
  const videoCopy = params.video.mode === 'copy';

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
  const candidate = videoCopy
    ? null
    : (encoderCandidate(params.video.codec, params.video.hwaccel) ?? null);
  if (!videoCopy && !candidate) {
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
  const encoderVerified = candidate !== null && capabilities?.encoders[candidate.name] === true;
  if (!videoCopy && candidate !== null && !encoderVerified && params.video.hwaccel !== 'none') {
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

  // Copy is constrained by the *source* stream's codec, not by the (ignored)
  // encoder selection.
  const muxCodec = videoCopy ? facts.video_codec : params.video.codec;
  if (!CONTAINER_VIDEO_CODECS[params.container].includes(muxCodec as VideoCodec)) {
    return {
      ok: false,
      error: {
        code: 'container_incompatible',
        message: videoCopy
          ? 'The source video codec cannot be stream-copied into the selected container.'
          : 'The selected video codec cannot be muxed into the selected container.',
        hint: videoCopy
          ? 'Pick a different container, or switch to re-encoding.'
          : 'Choose a compatible container or video codec.',
        details: { container: params.container, video_codec: muxCodec },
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

  if (!videoCopy && params.video.pixel_format === 'yuv420p10le' && params.video.codec === 'h264') {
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

  const audioMode = params.audio.mode;
  const audioTrack = params.audio.track ?? 0;
  if (audioMode !== 'none' && facts.audio.length > 0 && audioTrack >= facts.audio.length) {
    return {
      ok: false,
      error: {
        code: 'parameter_invalid',
        message: 'The selected audio track does not exist in the source.',
        hint: `This source has ${facts.audio.length} audio track(s); pick a 0-based index below that.`,
        details: { fields: [{ field: 'audio.track', reason: 'out_of_range' }] },
      },
    };
  }
  const firstAudioCodec = facts.audio[audioTrack]?.codec ?? null;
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
  const tonemap = params.video.tonemap ?? 'auto';
  let pixelFormat = params.video.pixel_format;

  // Stream copy keeps the source frames untouched: no tone mapping, scaling,
  // frame-rate conversion or filter capability checks.
  if (!videoCopy) {
    // --- HDR / tonemap (ffmpeg.md §4) -------------------------------------
    if (facts.hdr && tonemap !== 'none') {
      // The chain normalises the HDR signal to linear light, tone-maps to SDR
      // and tags the result BT.709. `auto` selects the hable curve.
      const curve = tonemap === 'bt2390' ? 'bt2390' : 'hable';
      const chainLast = pixelFormat === 'yuv420p10le' ? 'yuv420p10le' : 'yuv420p';
      filters.push(
        'zscale=t=linear:npl=100',
        'format=gbrpf32le',
        'zscale=p=bt709',
        `tonemap=tonemap=${curve}:desat=0`,
        'zscale=t=bt709:m=bt709:r=tv',
        `format=${chainLast}`,
      );
      warnings.push({
        code: 'hdr_tonemapped',
        message: 'HDR source tone-mapped to SDR (BT.709).',
      });
    } else if (facts.hdr && tonemap === 'none') {
      // docs/spec.md §4.3: `none` keeps the HDR signal, which needs a 10-bit
      // capable encoder; H.264 in this build is 8-bit only and cannot carry it.
      if (params.video.codec === 'h264') {
        return {
          ok: false,
          error: {
            code: 'hdr_unsupported',
            message: 'The H.264 encoder cannot carry HDR metadata without tone mapping.',
            hint: 'Use hevc/av1/vp9 for tonemap "none", or keep tonemap "auto" to convert to SDR.',
            details: {
              transfer: facts.color.transfer,
              primaries: facts.color.primaries,
              matrix: facts.color.matrix,
            },
          },
        };
      }
      pixelFormat = 'yuv420p10le';
      warnings.push({
        code: 'hdr_tonemap_disabled',
        message:
          'HDR metadata is kept without tone mapping and the output is forced to 10-bit; playback may look washed out.',
      });
    }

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
            details: {
              fields: [{ field: 'video.resolution', reason: 'source_dimensions_unknown' }],
            },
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
    !videoCopy &&
    pixelFormat === 'yuv420p' &&
    ((facts.bit_depth ?? 8) > 8 || (facts.pix_fmt ?? '').includes('422'))
  ) {
    warnings.push({
      code: 'bit_depth_reduced',
      message: 'The source is 10-bit or 4:2:2; the output is converted to 8-bit yuv420p.',
    });
  }

  // --- Audio / subtitles source features ----------------------------------
  if (audioMode !== 'none') {
    if (facts.audio.length === 0) {
      warnings.push({
        code: 'audio_missing',
        message: 'The source has no audio stream; the trial output has no audio.',
      });
    } else if (facts.audio.length > 1) {
      warnings.push({
        code: 'audio_tracks_dropped',
        message: `Only audio track ${audioTrack + 1} of ${facts.audio.length} is kept.`,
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
  const targetMb = params.target_size_mb ?? null;
  const derived: string[] = [];
  const codecFlags: string[] = [];
  let qualityOption: string | null = null;
  let speedValue: string | null = null;
  let advancedFlags: string[] = [];

  const durationMs = trimmedDurationMs(facts, params);
  let pass1: TwoPassPlan | null = null;

  if (!videoCopy && plan !== null) {
    if (targetMb !== null) {
      // docs/ffmpeg.md §6.1: total kbps = mb * 8192 / s; the video rate
      // subtracts the audio rate and 1% container overhead. `target_size_mb`
      // overrides quality entirely (§6.3), so the hash keeps the target.
      const durationS = durationMs !== null && durationMs > 0 ? durationMs / 1000 : null;
      if (durationS === null) {
        return {
          ok: false,
          error: {
            code: 'parameter_invalid',
            message: 'The source duration is unknown, so the target size cannot be planned.',
            hint: 'Probe the source again, or set video.quality or video.bitrate instead.',
            details: { fields: [{ field: 'target_size_mb', reason: 'duration_required' }] },
          },
        };
      }
      const audioKbps =
        audioMode === 'encode'
          ? (params.audio.bitrate ?? 0) / 1000
          : audioMode === 'copy'
            ? (facts.audio[0]?.bitrate ?? 0) / 1000
            : 0;
      const videoKbps = Math.round(((targetMb * 8192) / durationS) * 0.99 - audioKbps);
      if (videoKbps <= 0) {
        return {
          ok: false,
          error: {
            code: 'parameter_invalid',
            message: 'The target size is too small for this duration and audio rate.',
            hint: 'Raise target_size_mb, or trim the source; the video bitrate cannot be zero.',
            details: {
              fields: [{ field: 'target_size_mb', reason: 'target_too_small' }],
              video_kbps: videoKbps,
            },
          },
        };
      }
      if (videoKbps > 1_000_000) {
        return {
          ok: false,
          error: {
            code: 'parameter_invalid',
            message: 'The derived video bitrate exceeds the reasonable range.',
            hint: 'Lower target_size_mb; the bitrate field itself stops at 1 Gbit/s.',
            details: {
              fields: [{ field: 'target_size_mb', reason: 'target_too_large' }],
              video_kbps: videoKbps,
            },
          },
        };
      }
      // `videoKbps` is kbps (ffmpeg.md §6.1); `-b:v` takes bits per second.
      const built = bitrateFlags(plan, videoKbps * 1000);
      codecFlags.push(...built);
      derived.push(...built);
      if (params.video.hwaccel !== 'none') {
        warnings.push({
          code: 'two_pass_unsupported',
          message:
            'Hardware encoders do not support two-pass rate control; a single pass targets the bitrate and the size will be less exact.',
        });
      } else if (input.passlogBase !== undefined && input.passlogBase !== null) {
        pass1 = { argv: [], passlog_prefix: input.passlogBase };
      }
    } else if (quality !== null) {
      qualityOption = plan.qualityOption;
      const built = qualityFlags(plan, quality);
      codecFlags.push(...built.flags);
      derived.push(...built.derived);
    } else if (bitrate !== null) {
      const built = bitrateFlags(plan, bitrate);
      codecFlags.push(...built);
      derived.push(...built);
    }

    speedValue = plan.speed[params.video.speed];
    codecFlags.push(plan.speedOption, speedValue);
    const speedExtras = plan.speedExtras?.[params.video.speed];
    if (speedExtras !== undefined) {
      codecFlags.push(...speedExtras);
      derived.push(...speedExtras);
    }

    advancedFlags = advancedToFlags(params.video.advanced);
  }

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
    if (params.audio.channels === 'stereo' || params.audio.channels === 'mono') {
      const count = params.audio.channels === 'mono' ? '1' : '2';
      audioFlags.push('-ac', count);
      derived.push('-ac', count);
    }
    if (params.audio.sample_rate !== null) {
      audioFlags.push('-ar', String(params.audio.sample_rate));
      derived.push('-ar', String(params.audio.sample_rate));
    }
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

  const pixFmtFlags = videoCopy ? [] : ['-pix_fmt', pixelFormat];
  if (pixFmtFlags.length > 0) {
    derived.unshift(...pixFmtFlags);
  }

  // --- argv ---------------------------------------------------------------
  // The executable is not part of the stored argv: the runner spawns
  // `[ffmpegPath, ...argv]`, so the plan stays the same when ffmpeg moves.
  const argv: string[] = ['-hide_banner', '-nostdin', '-y'];
  if (params.trim.start_ms > 0) {
    argv.push('-ss', formatSeconds(params.trim.start_ms));
  }
  argv.push('-i', input.sourcePath);
  if (params.trim.end_ms !== null && durationMs !== null) {
    argv.push('-t', formatSeconds(durationMs));
  }

  // Stream selection: first video, the chosen audio track, and (only for mkv
  // copy) subs.
  argv.push('-map', '0:v:0');
  if (audioMode !== 'none' && facts.audio.length > 0) {
    argv.push('-map', `0:a:${audioTrack}`);
  }
  if (params.subtitles === 'copy') {
    argv.push('-map', '0:s?');
  }

  if (filters.length > 0) {
    argv.push('-vf', filters.join(','));
  }
  if (videoCopy) {
    argv.push('-c:v', 'copy');
  } else if (plan !== null) {
    argv.push('-c:v', plan.name, ...codecFlags, ...advancedFlags, ...pixFmtFlags);
  }
  argv.push(...audioFlags, ...subtitleFlags, ...muxerFlags);
  // `-progress pipe:1` makes the runner parse key=value progress blocks from
  // stdout; `-nostats` keeps plain `stats` lines out of that stream.
  argv.push('-progress', 'pipe:1', '-nostats');
  argv.push(input.outputPath);
  if (pass1 !== null) {
    // docs/ffmpeg.md §6.2: the stored argv is the `-pass 2` run; the runner
    // executes `pass1.argv` first, both sharing the same passlog prefix.
    argv.splice(argv.length - 1, 0, '-pass', '2', '-passlogfile', pass1.passlog_prefix);
    pass1.argv = pass1Argv(argv, pass1.passlog_prefix);
  }

  const compiled: CompiledView = {
    encoder: plan?.name ?? 'copy',
    quality_option: qualityOption,
    quality_value: quality,
    speed_option: plan?.speedOption ?? null,
    speed_value: speedValue,
    filters,
    derived_flags: derived,
    advanced_flags: advancedFlags,
    compiler_version: COMPILER_VERSION,
    ffmpeg_path: input.ffmpegPath,
    ffmpeg_version: input.ffmpegVersion,
    capability_digest: capabilities?.digest ?? null,
  };

  return {
    ok: true,
    argv,
    compiled,
    warnings,
    duration_ms: durationMs,
    ...(pass1 !== null ? { pass1 } : {}),
  };
}

/**
 * Builds the `-pass 1` analysis run from the pass-2 body: same video mapping,
 * filters and rate flags, but the output becomes `-f null -`, audio is off,
 * and muxer-specific options that the null muxer rejects are removed.
 */
function pass1Argv(pass2Argv: string[], passlogPrefix: string): string[] {
  const body = pass2Argv.slice(0, -1); // drop the real output path
  const cleaned: string[] = [];
  for (let index = 0; index < body.length; index += 1) {
    const flag = body[index];
    const value = body[index + 1];
    if (
      (flag === '-f' && MUXER_NAMES.has(value ?? '')) ||
      flag === '-movflags' ||
      flag === '-c:s' ||
      (flag === '-map' && value === '0:s?')
    ) {
      index += 1;
      continue;
    }
    cleaned.push(flag);
  }
  return [...cleaned, '-pass', '1', '-passlogfile', passlogPrefix, '-an', '-f', 'null', '-'];
}

const MUXER_NAMES: ReadonlySet<string> = new Set(['mp4', 'matroska', 'webm']);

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
