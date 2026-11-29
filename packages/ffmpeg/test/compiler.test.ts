import { describe, expect, test } from 'bun:test';
import {
  type CapabilitySnapshot,
  type CompileFacts,
  type CompileParams,
  compileTrial,
  createProgressTracker,
  parseProgressLine,
  parseSpeed,
  trimmedDurationMs,
} from '../src/index';

const sourcePath = 'C:/media/source.mp4';
const outputPath = 'C:/data/tmp/trials/t_1.mp4';
const ffmpegPath = 'C:/ffmpeg/bin/ffmpeg.exe';

const baseFacts: CompileFacts = {
  duration_ms: 10_000,
  width: 1920,
  height: 1080,
  display_width: 1920,
  display_height: 1080,
  rotation: 0,
  sar: '1:1',
  fps: 30,
  avg_fps: 30,
  vfr: false,
  pix_fmt: 'yuv420p',
  bit_depth: 8,
  hdr: false,
  color: {
    primaries: 'bt709',
    transfer: 'bt709',
    matrix: 'bt709',
    range: 'tv',
  },
  video_codec: 'h264',
  audio: [{ codec: 'aac', bitrate: 128000 }],
  subtitle_count: 0,
};

function params(overrides: {
  video?: Partial<CompileParams['video']>;
  audio?: Partial<CompileParams['audio']>;
  container?: CompileParams['container'];
  faststart?: boolean;
  subtitles?: CompileParams['subtitles'];
  trim?: CompileParams['trim'];
  target_size_mb?: number | null;
}): CompileParams {
  return {
    video: {
      mode: 'encode',
      codec: 'h264',
      hwaccel: 'none',
      quality: 23,
      bitrate: null,
      speed: 'medium',
      resolution: 'source',
      fps: null,
      pixel_format: 'yuv420p',
      tonemap: 'auto',
      advanced: {},
      ...overrides.video,
    },
    audio: {
      mode: 'encode',
      codec: 'aac',
      bitrate: 128000,
      channels: 'stereo',
      sample_rate: null,
      track: null,
      ...overrides.audio,
    },
    container: overrides.container ?? 'mp4',
    faststart: overrides.faststart ?? true,
    subtitles: overrides.subtitles ?? 'none',
    trim: overrides.trim ?? { start_ms: 0, end_ms: null },
    target_size_mb: overrides.target_size_mb ?? null,
  };
}

function compile(
  value: CompileParams,
  facts: Partial<CompileFacts> = {},
  output = outputPath,
  capabilities: CapabilitySnapshot | null = null,
) {
  return compileTrial({
    facts: { ...baseFacts, ...facts },
    params: value,
    sourcePath,
    outputPath: output,
    ffmpegPath,
    ffmpegVersion: '9.0',
    capabilities,
  });
}

function snapshot(
  encoders: Record<string, boolean>,
  filters: Record<string, boolean> = {},
): CapabilitySnapshot {
  return { digest: 'a'.repeat(64), encoders, filters };
}

function argvOf(value: CompileParams, facts: Partial<CompileFacts> = {}): string[] {
  const result = compile(value, facts);
  if (!result.ok) {
    throw new Error(`compile failed: ${result.error.code}`);
  }
  return result.argv;
}

function warningsOf(value: CompileParams, facts: Partial<CompileFacts> = {}): string[] {
  const result = compile(value, facts);
  if (!result.ok) {
    throw new Error(`compile failed: ${result.error.code}`);
  }
  return result.warnings.map((warning) => warning.code);
}

function pairs(argv: string[]): string[][] {
  const result: string[][] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] as string;
    if (token.startsWith('-')) {
      result.push([token, argv[index + 1] ?? '']);
    }
  }
  return result;
}

/** Value that follows a flag; undefined when the flag is absent. */
function valueAfter(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index < 0 ? undefined : argv[index + 1];
}

describe('trial compiler argv (design.md §6)', () => {
  test('H.264: libx264 with CRF, preset, pix_fmt and AAC stereo', () => {
    const result = compile(params({}));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.argv.slice(0, 5)).toEqual(['-hide_banner', '-nostdin', '-y', '-i', sourcePath]);
    expect(result.argv.at(-1)).toBe(outputPath);
    expect(valueAfter(result.argv, '-c:v')).toBe('libx264');
    expect(valueAfter(result.argv, '-crf')).toBe('23');
    expect(valueAfter(result.argv, '-preset')).toBe('medium');
    expect(valueAfter(result.argv, '-pix_fmt')).toBe('yuv420p');
    expect(valueAfter(result.argv, '-c:a')).toBe('aac');
    expect(valueAfter(result.argv, '-b:a')).toBe('128000');
    expect(valueAfter(result.argv, '-ac')).toBe('2');
    expect(result.argv).toContain('-sn');
    expect(valueAfter(result.argv, '-f')).toBe('mp4');
    expect(valueAfter(result.argv, '-movflags')).toBe('+faststart');
    expect(valueAfter(result.argv, '-progress')).toBe('pipe:1');
    expect(result.argv).toContain('-nostats');
    expect(result.argv).toContain('-map');
    expect(result.compiled).toMatchObject({
      encoder: 'libx264',
      quality_option: '-crf',
      quality_value: 23,
      speed_option: '-preset',
      speed_value: 'medium',
      compiler_version: 4,
      ffmpeg_version: '9.0',
      capability_digest: null,
      filters: [],
    });
    expect(result.duration_ms).toBe(10_000);
  });

  test('HEVC uses libx265 with its own CRF default and no faststart on mkv', () => {
    const argv = argvOf(params({ video: { codec: 'hevc', quality: 28 }, container: 'mkv' }));
    const flags = pairs(argv);
    expect(flags).toContainEqual(['-c:v', 'libx265']);
    expect(flags).toContainEqual(['-crf', '28']);
    expect(flags).toContainEqual(['-f', 'matroska']);
    expect(argv).not.toContain('-movflags');
    expect(argv).not.toContain('-t');
  });

  test('AV1 uses libsvtav1 with integer presets', () => {
    const result = compile(params({ video: { codec: 'av1', speed: 'fast' }, container: 'mkv' }));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const flags = pairs(result.argv);
    expect(flags).toContainEqual(['-c:v', 'libsvtav1']);
    expect(flags).toContainEqual(['-preset', '10']);
    expect(result.compiled.speed_value).toBe('10');
  });

  test('VP9 gets CRF with -b:v 0, row-mt, cpu-used and deadline', () => {
    const result = compile(
      params({
        video: { codec: 'vp9', quality: 32, speed: 'medium' },
        container: 'webm',
        audio: { mode: 'encode', codec: 'opus', bitrate: 96000 },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const flags = pairs(result.argv);
    expect(flags).toContainEqual(['-c:v', 'libvpx-vp9']);
    expect(flags).toContainEqual(['-crf', '32']);
    expect(flags).toContainEqual(['-b:v', '0']);
    expect(flags).toContainEqual(['-row-mt', '1']);
    expect(flags).toContainEqual(['-cpu-used', '4']);
    expect(flags).toContainEqual(['-deadline', 'good']);
    expect(flags).toContainEqual(['-c:a', 'libopus']);
    expect(flags).toContainEqual(['-f', 'webm']);
    expect(result.compiled.derived_flags).toContain('-b:v');
  });

  test('a bitrate replaces CRF with -b:v', () => {
    const result = compile(params({ video: { quality: null, bitrate: 2_500_000 } }));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const flags = pairs(result.argv);
    expect(flags).toContainEqual(['-b:v', '2500000']);
    expect(result.argv).not.toContain('-crf');
    expect(result.compiled.quality_option).toBeNull();
    expect(result.compiled.quality_value).toBeNull();
  });

  test('advanced keys map to explicit encoder flags', () => {
    const argv = argvOf(
      params({
        video: {
          advanced: { profile: 'high', level: '4.1', tune: 'film', gop: 48, bframes: 3, refs: 4 },
        },
      }),
    );
    const flags = pairs(argv);
    expect(flags).toContainEqual(['-profile:v', 'high']);
    expect(flags).toContainEqual(['-level:v', '4.1']);
    expect(flags).toContainEqual(['-tune', 'film']);
    expect(flags).toContainEqual(['-g', '48']);
    expect(flags).toContainEqual(['-bf', '3']);
    expect(flags).toContainEqual(['-refs', '4']);
  });
});

describe('trial compiler target size (docs/ffmpeg.md §6)', () => {
  const targetParams = (): CompileParams => params({ target_size_mb: 8, video: { quality: null } });

  test('a software target-size plan compiles pass 2 plus a pass-1 analysis run', () => {
    const result = compileTrial({
      facts: baseFacts,
      params: targetParams(),
      sourcePath,
      outputPath,
      ffmpegPath,
      ffmpegVersion: '9.0',
      capabilities: null,
      passlogBase: 'C:/data/tmp/t_1',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    // 8 MB over 10 s at 99% minus 128 kbps audio → 6360 kbps video.
    expect(pairs(result.argv)).toContainEqual(['-b:v', '6360000']);
    expect(pairs(result.argv)).toContainEqual(['-pass', '2']);
    expect(pairs(result.argv)).toContainEqual(['-passlogfile', 'C:/data/tmp/t_1']);
    expect(result.argv.at(-1)).toBe(outputPath);
    expect(result.pass1).not.toBeNull();
    if (result.pass1) {
      expect(result.pass1.passlog_prefix).toBe('C:/data/tmp/t_1');
      expect(pairs(result.pass1.argv)).toContainEqual(['-pass', '1']);
      expect(pairs(result.pass1.argv)).toContainEqual(['-passlogfile', 'C:/data/tmp/t_1']);
      expect(pairs(result.pass1.argv)).toContainEqual(['-f', 'null']);
      expect(result.pass1.argv.at(-1)).toBe('-');
      expect(result.pass1.argv).toContain('-an');
      // Muxer-only flags and the real output path never reach the null muxer.
      expect(result.pass1.argv).not.toContain('-movflags');
      expect(result.pass1.argv).not.toContain(outputPath);
    }
  });

  test('a hardware target-size encode stays single-pass and warns', () => {
    const result = compile(
      params({ target_size_mb: 8, video: { quality: null, hwaccel: 'nvenc' } }),
      {},
      outputPath,
      snapshot({ h264_nvenc: true }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.argv).not.toContain('-pass');
    expect(result.pass1).toBeUndefined();
    expect(result.warnings.map((warning) => warning.code)).toContain('two_pass_unsupported');
  });

  test('without a passlog base the plan stays single-pass', () => {
    const result = compile(targetParams());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.argv).not.toContain('-pass');
      expect(result.pass1).toBeUndefined();
    }
  });

  test('an unknown duration cannot plan a target size', () => {
    const result = compile(targetParams(), { duration_ms: null });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('parameter_invalid');
      expect(result.error.details.fields).toEqual([
        { field: 'target_size_mb', reason: 'duration_required' },
      ]);
    }
  });

  test('unreachable targets are rejected with parameter_invalid', () => {
    const tooSmall = compile(targetParams(), { duration_ms: 3_600_000 });
    expect(tooSmall.ok).toBe(false);
    if (!tooSmall.ok) {
      expect(tooSmall.error.details.fields).toEqual([
        { field: 'target_size_mb', reason: 'target_too_small' },
      ]);
    }
    const huge = compile(params({ target_size_mb: 102400, video: { quality: null } }), {
      duration_ms: 10_000,
    });
    expect(huge.ok).toBe(false);
    if (!huge.ok) {
      expect(huge.error.details.fields).toEqual([
        { field: 'target_size_mb', reason: 'target_too_large' },
      ]);
    }
  });
});

describe('trial compiler geometry', () => {
  test('1080p on a portrait source scales the short side and keeps SAR square', () => {
    const result = compile(params({ video: { resolution: '1080p' } }), {
      width: 1440,
      height: 2560,
      display_width: 1440,
      display_height: 2560,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.compiled.filters).toEqual(['scale=-2:1080']);
    expect(valueAfter(result.argv, '-vf')).toBe('scale=-2:1080');
  });

  test('a smaller source is never upscaled', () => {
    const result = compile(params({ video: { resolution: '1080p' } }), {
      width: 640,
      height: 360,
      display_width: 640,
      display_height: 360,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.compiled.filters).toEqual([]);
    }
  });

  test('rotation uses display geometry for the short side', () => {
    const result = compile(params({ video: { resolution: '720p' } }), {
      width: 1920,
      height: 1080,
      display_width: 1080,
      display_height: 1920,
      rotation: 90,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.compiled.filters).toEqual(['scale=-2:720']);
    }
  });

  test('odd dimensions and non-square pixels are normalised with a warning', () => {
    const result = compile(params({}), {
      width: 1919,
      height: 1079,
      display_width: 1919,
      display_height: 1079,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.compiled.filters).toEqual(['scale=trunc(iw*sar/2)*2:-2', 'setsar=1']);
      expect(result.warnings.map((warning) => warning.code)).toContain('dimensions_adjusted');
    }

    const anamorphic = compile(params({}), { sar: '4:3', display_width: 1920 });
    expect(anamorphic.ok).toBe(true);
    if (anamorphic.ok) {
      expect(anamorphic.warnings.map((warning) => warning.code)).toContain('dimensions_adjusted');
    }
  });

  test('VFR without an explicit fps uses the average rate and warns', () => {
    const result = compile(params({}), { vfr: true, fps: 60, avg_fps: 29.97 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.compiled.filters).toEqual(['fps=29.97']);
      expect(result.warnings.map((warning) => warning.code)).toContain('vfr_converted');
    }
  });

  test('an explicit fps always wins over the average rate', () => {
    const result = compile(params({ video: { fps: 24 } }), { vfr: true, avg_fps: 29.97 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.compiled.filters).toEqual(['fps=24']);
      expect(result.warnings.map((warning) => warning.code)).not.toContain('vfr_converted');
    }
  });
});

describe('trial compiler source-feature policy (docs/spec.md §4.7)', () => {
  const hdrFacts = {
    hdr: true,
    pix_fmt: 'yuv420p10le',
    bit_depth: 10,
    color: { primaries: 'bt2020', transfer: 'smpte2084', matrix: 'bt2020nc', range: 'tv' },
  };

  test('HDR sources tonemap to SDR by default; none keeps 10-bit (docs/spec.md §4.3)', () => {
    const auto = compile(params({}), hdrFacts);
    expect(auto.ok).toBe(true);
    if (auto.ok) {
      expect(valueAfter(auto.argv, '-vf')).toBe(
        'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p',
      );
      expect(valueAfter(auto.argv, '-pix_fmt')).toBe('yuv420p');
    }
    // A 10-bit HDR source tonemapped into the default 8-bit output is also a
    // depth reduction (docs/spec.md §7.2).
    expect(warningsOf(params({}), hdrFacts)).toEqual(['hdr_tonemapped', 'bit_depth_reduced']);

    const bt2390 = compile(params({ video: { tonemap: 'bt2390' } }), hdrFacts);
    expect(bt2390.ok).toBe(true);
    if (bt2390.ok) {
      expect(valueAfter(bt2390.argv, '-vf')).toContain('tonemap=tonemap=bt2390:desat=0');
    }
  });

  test('tonemap none keeps the HDR signal at 10-bit; h264 cannot carry it', () => {
    const kept = compile(
      params({ video: { codec: 'hevc', tonemap: 'none' }, container: 'mkv' }),
      hdrFacts,
    );
    expect(kept.ok).toBe(true);
    if (kept.ok) {
      expect(valueAfter(kept.argv, '-pix_fmt')).toBe('yuv420p10le');
      expect(kept.warnings.map((warning) => warning.code)).toEqual(['hdr_tonemap_disabled']);
    }
    const rejected = compile(params({ video: { tonemap: 'none' } }), hdrFacts);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.error.code).toBe('hdr_unsupported');
    }
  });

  test('SDR sources ignore the tonemap field', () => {
    expect(valueAfter(argvOf(params({ video: { tonemap: 'bt2390' } })), '-vf')).toBeUndefined();
    expect(warningsOf(params({ video: { tonemap: 'bt2390' } }))).toEqual([]);
  });

  test('10-bit and 4:2:2 sources warn when converted to 8-bit, not when kept at 10-bit', () => {
    expect(warningsOf(params({}), { bit_depth: 10, pix_fmt: 'yuv420p10le' })).toContain(
      'bit_depth_reduced',
    );
    expect(warningsOf(params({}), { bit_depth: 8, pix_fmt: 'yuv422p' })).toContain(
      'bit_depth_reduced',
    );
    const kept = compile(
      params({ video: { codec: 'hevc', pixel_format: 'yuv420p10le' }, container: 'mkv' }),
      { bit_depth: 10, pix_fmt: 'yuv420p10le' },
    );
    expect(kept.ok).toBe(true);
    if (kept.ok) {
      expect(kept.warnings.map((warning) => warning.code)).not.toContain('bit_depth_reduced');
      expect(pairs(kept.argv)).toContainEqual(['-pix_fmt', 'yuv420p10le']);
    }
  });

  test('multiple audio tracks keep the first and warn', () => {
    const result = compile(params({}), {
      audio: [
        { codec: 'aac', bitrate: 128000 },
        { codec: 'ac3', bitrate: 384000 },
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.warnings.map((warning) => warning.code)).toContain('audio_tracks_dropped');
      expect(pairs(result.argv).filter(([flag]) => flag === '-map')).toHaveLength(2);
    }
  });

  test('audio none drops the audio map and adds -an', () => {
    const result = compile(params({ audio: { mode: 'none', codec: null, bitrate: null } }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.argv).toContain('-an');
      expect(result.argv).not.toContain('0:a:0');
    }
  });

  test('audio copy stream-copies without re-encoding', () => {
    const result = compile(
      params({
        audio: { mode: 'copy', codec: null, bitrate: null },
        container: 'mkv',
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const flags = pairs(result.argv);
      expect(flags).toContainEqual(['-c:a', 'copy']);
      expect(result.argv).not.toContain('-ac');
      expect(result.argv).not.toContain('-b:a');
    }
  });

  test('a source without audio warns instead of failing', () => {
    const result = compile(params({}), { audio: [] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.warnings.map((warning) => warning.code)).toContain('audio_missing');
      expect(
        pairs(result.argv).filter(([flag, value]) => flag === '-map' && value.startsWith('0:a')),
      ).toEqual([]);
    }
  });

  test('subtitles are dropped with a warning unless copied into mkv', () => {
    expect(warningsOf(params({}), { subtitle_count: 2 })).toContain('subtitles_dropped');

    const copied = compile(
      params({ subtitles: 'copy', container: 'mkv', audio: { mode: 'copy' } }),
      {
        subtitle_count: 2,
      },
    );
    expect(copied.ok).toBe(true);
    if (copied.ok) {
      const flags = pairs(copied.argv);
      expect(flags).toContainEqual(['-c:s', 'copy']);
      expect(flags).toContainEqual(['-map', '0:s?']);
      expect(copied.argv).not.toContain('-sn');
      expect(copied.warnings.map((warning) => warning.code)).not.toContain('subtitles_dropped');
    }
  });
});

describe('trial compiler capability snapshot', () => {
  test('a verified NVENC encoder compiles with CQ and the snapshot digest', () => {
    const digest = 'b'.repeat(64);
    const result = compile(params({ video: { hwaccel: 'nvenc', quality: 23 } }), {}, outputPath, {
      ...snapshot({ h264_nvenc: true }),
      digest,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const flags = pairs(result.argv);
    expect(flags).toContainEqual(['-c:v', 'h264_nvenc']);
    expect(flags).toContainEqual(['-rc', 'vbr']);
    expect(flags).toContainEqual(['-cq', '23']);
    expect(flags).toContainEqual(['-b:v', '0']);
    expect(flags).toContainEqual(['-preset', 'p4']);
    expect(result.compiled).toMatchObject({
      encoder: 'h264_nvenc',
      quality_option: '-cq',
      quality_value: 23,
      capability_digest: digest,
    });
    expect(result.compiled.derived_flags).toContain('-rc');
  });

  test('QSV and AMF use their own quality flags', () => {
    const qsv = compile(
      params({ video: { hwaccel: 'qsv', quality: 26 } }),
      {},
      outputPath,
      snapshot({ h264_qsv: true }),
    );
    expect(qsv.ok).toBe(true);
    if (qsv.ok) {
      expect(pairs(qsv.argv)).toContainEqual(['-global_quality', '26']);
      expect(qsv.compiled.quality_option).toBe('-global_quality');
    }

    const amf = compile(
      params({ video: { hwaccel: 'amf', quality: 22 } }),
      {},
      outputPath,
      snapshot({ h264_amf: true }),
    );
    expect(amf.ok).toBe(true);
    if (amf.ok) {
      const flags = pairs(amf.argv);
      expect(flags).toContainEqual(['-rc', 'cqp']);
      expect(flags).toContainEqual(['-qp_i', '22']);
      expect(flags).toContainEqual(['-qp_p', '22']);
      expect(amf.compiled.quality_option).toBe('-qp_i');
    }
  });

  test('hardware is rejected without a snapshot or a verified row', () => {
    const noSnapshot = compile(params({ video: { hwaccel: 'nvenc' } }));
    expect(noSnapshot.ok).toBe(false);
    if (!noSnapshot.ok) {
      expect(noSnapshot.error.code).toBe('encoder_missing');
    }

    const unverified = compile(
      params({ video: { hwaccel: 'nvenc' } }),
      {},
      outputPath,
      snapshot({ h264_nvenc: false }),
    );
    expect(unverified.ok).toBe(false);
    if (!unverified.ok) {
      expect(unverified.error.code).toBe('encoder_missing');
    }

    const absent = compile(
      params({ video: { hwaccel: 'qsv' } }),
      {},
      outputPath,
      snapshot({ h264_qsv: false }),
    );
    expect(absent.ok).toBe(false);
  });

  test('a snapshot does not block software after a failed verification', () => {
    const result = compile(params({}), {}, outputPath, snapshot({ libx264: false }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.compiled.encoder).toBe('libx264');
      expect(result.compiled.capability_digest).toBe('a'.repeat(64));
    }
  });

  test('an unimplemented hwaccel names the gap instead of blaming the build', () => {
    const result = compile(
      params({ video: { hwaccel: 'videotoolbox' } }),
      {},
      outputPath,
      snapshot({}),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('encoder_missing');
      expect(result.error.message).toContain('does not implement videotoolbox');
    }
  });

  test('a missing filter in the snapshot stops the compile', () => {
    const result = compile(
      params({ video: { resolution: '720p' } }),
      {
        width: 1920,
        height: 1080,
        display_width: 1920,
        display_height: 1080,
      },
      outputPath,
      snapshot({ libx264: true }, { scale: false }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('filter_missing');
    }
  });
});

describe('trial compiler trim and container guards', () => {
  test('trim puts -ss before -i and -t after it', () => {
    const result = compile(params({ trim: { start_ms: 1500, end_ms: 4500 } }));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.argv.indexOf('-ss')).toBeLessThan(result.argv.indexOf('-i'));
    expect(result.argv.indexOf('-t')).toBeGreaterThan(result.argv.indexOf('-i'));
    const flags = pairs(result.argv);
    expect(flags).toContainEqual(['-ss', '1.5']);
    expect(flags).toContainEqual(['-t', '3']);
    expect(result.duration_ms).toBe(3000);
  });

  test('an open-ended trim still yields a duration from the source', () => {
    expect(
      trimmedDurationMs({ duration_ms: 10_000 }, { trim: { start_ms: 2000, end_ms: null } }),
    ).toBe(8000);
    expect(trimmedDurationMs({ duration_ms: null }, { trim: { start_ms: 0, end_ms: 4000 } })).toBe(
      4000,
    );
    expect(
      trimmedDurationMs({ duration_ms: null }, { trim: { start_ms: 0, end_ms: null } }),
    ).toBeNull();
  });

  test('incompatible container, subtitle and pixel combinations fail', () => {
    const vp9Mp4 = compile(params({ video: { codec: 'vp9' }, container: 'mp4' }));
    expect(vp9Mp4.ok).toBe(false);
    if (!vp9Mp4.ok) {
      expect(vp9Mp4.error.code).toBe('container_incompatible');
    }

    const subsMp4 = compile(params({ subtitles: 'copy' }));
    expect(subsMp4.ok).toBe(false);
    if (!subsMp4.ok) {
      expect(subsMp4.error.code).toBe('parameter_invalid');
      expect(subsMp4.error.details.fields).toEqual([
        { field: 'subtitles', reason: 'copy_requires_mkv' },
      ]);
    }

    const hwaccel = compile(params({ video: { hwaccel: 'nvenc' } }));
    expect(hwaccel.ok).toBe(false);

    const tenBit264 = compile(params({ video: { pixel_format: 'yuv420p10le' } }));
    expect(tenBit264.ok).toBe(false);
  });

  test('a source without video is rejected instead of guessed', () => {
    const result = compile(params({}), { video_codec: null });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('parameter_invalid');
    }
  });
});

describe('progress parsing (design.md §6)', () => {
  test('a complete block updates progress and speed, and end marks completion', () => {
    const tracker = createProgressTracker(10_000);
    expect(tracker.state().progress).toBeNull();
    expect(tracker.consume('out_time_ms=2500000')).toBe(false);
    expect(tracker.consume('speed=1.5x')).toBe(false);
    expect(tracker.consume('progress=continue')).toBe(true);
    expect(tracker.state()).toMatchObject({ progress: 0.25, speed: 1.5, ended: false });

    tracker.consume('out_time_ms=10000000');
    tracker.consume('speed=N/A');
    tracker.consume('progress=end');
    expect(tracker.state()).toMatchObject({ progress: 1, ended: true });
  });

  test('negative and out-of-range samples are ignored', () => {
    const tracker = createProgressTracker(10_000);
    tracker.consume('out_time_ms=-5000');
    tracker.consume('speed=-1x');
    tracker.consume('progress=continue');
    expect(tracker.state()).toMatchObject({ progress: null, speed: null });

    tracker.consume('out_time_ms=20000000');
    tracker.consume('progress=continue');
    expect(tracker.state().progress).toBeNull();
  });

  test('without a duration only speed and size are tracked', () => {
    const tracker = createProgressTracker(null);
    tracker.consume('out_time_ms=5000000');
    tracker.consume('total_size=1024');
    tracker.consume('speed=2x');
    tracker.consume('progress=continue');
    expect(tracker.state()).toMatchObject({ progress: null, speed: 2, output_bytes: 1024 });
  });

  test('line helpers reject garbage', () => {
    expect(parseProgressLine('  out_time_ms=12  ')).toEqual({ key: 'out_time_ms', value: '12' });
    expect(parseProgressLine('=nope')).toBeNull();
    expect(parseProgressLine('no equals')).toBeNull();
    expect(parseProgressLine('Bad Key=1')).toBeNull();
    expect(parseSpeed('2.10x')).toBe(2.1);
    expect(parseSpeed('N/A')).toBeNull();
    expect(parseSpeed('fast')).toBeNull();
  });
});

describe('trial compiler copy mode (docs/spec.md §4.2)', () => {
  test('copy remuxes the source stream with no re-encode flags', () => {
    const argv = argvOf(params({ video: { mode: 'copy', quality: null, bitrate: null } }), {});
    const flags = pairs(argv);
    expect(flags).toContainEqual(['-c:v', 'copy']);
    expect(argv).not.toContain('-vf');
    expect(argv).not.toContain('-crf');
    expect(argv).not.toContain('-pix_fmt');
    expect(flags).toContainEqual(['-f', 'mp4']);
  });

  test('copy validates the source codec against the container, not the picker', () => {
    const result = compile(params({ video: { mode: 'copy', quality: null, bitrate: null } }), {
      video_codec: 'vp9',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('container_incompatible');
      expect(result.error.details).toMatchObject({ video_codec: 'vp9', container: 'mp4' });
    }
  });

  test('copy compiles even when the encoder picker would be unavailable', () => {
    const result = compile(params({ video: { mode: 'copy', codec: 'av1', quality: null } }), {});
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(pairs(result.argv)).toContainEqual(['-c:v', 'copy']);
      expect(result.compiled.encoder).toBe('copy');
    }
  });
});

describe('trial compiler audio options (docs/spec.md §4.2)', () => {
  test('channels, sample rate and track map to -ac/-ar/-map', () => {
    const result = compile(params({ audio: { channels: 'mono', sample_rate: 48000, track: 1 } }), {
      audio: [
        { codec: 'aac', bitrate: 128000 },
        { codec: 'aac', bitrate: 96000 },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const flags = pairs(result.argv);
    expect(flags).toContainEqual(['-ac', '1']);
    expect(flags).toContainEqual(['-ar', '48000']);
    expect(flags).toContainEqual(['-map', '0:a:1']);
    expect(
      result.warnings.some(
        (warning) => warning.code === 'audio_tracks_dropped' && warning.message.includes('2 of 2'),
      ),
    ).toBe(true);
  });

  test('source channels omit -ac; an out-of-range track is rejected', () => {
    const plain = compile(params({ audio: { channels: 'source' } }), {});
    expect(plain.ok).toBe(true);
    if (plain.ok) {
      expect(pairs(plain.argv).some(([flag]) => flag === '-ac')).toBe(false);
    }

    const missing = compile(params({ audio: { track: 3 } }), {});
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe('parameter_invalid');
      expect(missing.error.details).toMatchObject({
        fields: [{ field: 'audio.track', reason: 'out_of_range' }],
      });
    }
  });
});
