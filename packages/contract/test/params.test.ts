import { describe, expect, test } from 'bun:test';
import {
  canonicalParamsJson,
  canonicalStringify,
  DEFAULT_PARAMS,
  expandParams,
  findBuiltinPreset,
  PARAMS_CONTRACT,
  paramsInputSchema,
  paramsLabel,
  QUALITY_DEFAULT,
  TARGET_SIZE_TOLERANCE_RATIO,
  targetSizeDeviation,
  videoAdvancedSchema,
} from '../src/index';

function fieldsOf(input: unknown, context?: { duration_ms?: number | null }): string[] {
  const result = expandParams(input, context);
  return result.ok ? [] : result.fields.map((field) => `${field.field}:${field.reason}`);
}

describe('params defaults (interface.md §5.1)', () => {
  test('an empty object expands to the documented defaults', () => {
    const result = expandParams({});
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.params).toEqual(DEFAULT_PARAMS);
    expect(result.params.audio).toEqual({
      mode: 'encode',
      codec: 'aac',
      bitrate: 128000,
      channels: 'stereo',
      sample_rate: null,
      track: null,
    });
    expect(result.params.trim).toEqual({ start_ms: 0, end_ms: null });
  });

  test('the quality default follows the chosen codec', () => {
    const codecs = { h264: 23, hevc: 28, av1: 35, vp9: 32 } as const;
    for (const [codec, quality] of Object.entries(codecs)) {
      const result = expandParams({ video: { codec }, container: 'mkv' });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.params.video.quality).toBe(quality);
        expect(result.params.video.bitrate).toBeNull();
      }
    }
  });

  test('an omitted input is treated as the empty object', () => {
    const result = expandParams(undefined);
    expect(result.ok).toBe(true);
  });

  test('audio defaults depend on the mode', () => {
    expect(expandParams({ audio: { mode: 'copy' } })).toMatchObject({
      ok: true,
      params: { audio: { mode: 'copy', codec: null, bitrate: null } },
    });
    expect(expandParams({ audio: { mode: 'none' } })).toMatchObject({
      ok: true,
      params: { audio: { mode: 'none', codec: null, bitrate: null } },
    });
  });
});

describe('params validation matrix', () => {
  test('unknown keys are rejected at every level', () => {
    expect(fieldsOf({ bogus: 1 })).toEqual(['bogus:unknown_key']);
    expect(fieldsOf({ video: { bogus: 1 } })).toEqual(['video.bogus:unknown_key']);
    expect(fieldsOf({ video: { advanced: { bogus: 1 } } })).toEqual([
      'video.advanced.bogus:unknown_key',
    ]);
    expect(fieldsOf({ trim: { start: 1 } })).toEqual(['trim.start:unknown_key']);
    expect(paramsInputSchema.safeParse({ video: { quality: '23' } }).success).toBe(false);
    expect(videoAdvancedSchema.safeParse({ tune: 'film' }).success).toBe(true);
  });

  test('quality and bitrate are exactly one non-null after defaults', () => {
    // docs/spec.md §4.2: all three empty expands to the encoder default
    // quality; an explicit `quality: null` is the same as omitting the field.
    const defaulted = expandParams({ video: { quality: null } });
    expect(defaulted.ok).toBe(true);
    if (defaulted.ok) {
      expect(defaulted.params.video.quality).toBe(QUALITY_DEFAULT.h264);
      expect(defaulted.params.video.bitrate).toBeNull();
    }
    expect(fieldsOf({ video: { quality: 20, bitrate: 2_000_000 } })).toEqual([
      'video.quality:quality_and_bitrate_exclusive',
    ]);
    expect(fieldsOf({ video: { quality: 52 } })).toEqual(['video.quality:above_51_for_h264']);
    expect(fieldsOf({ video: { codec: 'av1', quality: 64 }, container: 'mkv' })).toEqual([
      'video.quality:above_maximum',
    ]);
    const bitrateOnly = expandParams({ video: { bitrate: 2_000_000 } });
    expect(bitrateOnly.ok).toBe(true);
    if (bitrateOnly.ok) {
      expect(bitrateOnly.params.video.quality).toBeNull();
      expect(bitrateOnly.params.video.bitrate).toBe(2_000_000);
    }
  });

  test('audio copy and none require a null codec and bitrate', () => {
    expect(fieldsOf({ audio: { mode: 'copy', codec: 'aac' } })).toEqual([
      'audio.codec:must_be_null_for_copy_or_none',
    ]);
    expect(fieldsOf({ audio: { mode: 'none', bitrate: 128000 } })).toEqual([
      'audio.bitrate:must_be_null_for_copy_or_none',
    ]);
    expect(fieldsOf({ audio: { mode: 'encode', codec: null } })).toEqual([
      'audio.codec:required_when_mode_encode',
    ]);
    expect(fieldsOf({ audio: { codec: 'opus' } })).toEqual(['audio.codec:incompatible_with_mp4']);
    expect(
      expandParams({ audio: { codec: 'opus' }, container: 'webm', video: { codec: 'vp9' } }),
    ).toMatchObject({ ok: true });
  });

  test('container x codec compatibility matches the encoder matrix', () => {
    // Default audio (aac) is also incompatible with webm, so the audio default
    // is disabled where only the video axis is under test.
    expect(
      fieldsOf({ video: { codec: 'h264' }, container: 'webm', audio: { mode: 'none' } }),
    ).toEqual(['container:incompatible_with_h264']);
    expect(
      fieldsOf({ video: { codec: 'vp9' }, container: 'mp4', audio: { mode: 'none' } }),
    ).toEqual(['container:incompatible_with_vp9']);
    expect(fieldsOf({ video: { codec: 'h264' }, container: 'webm' })).toEqual([
      'container:incompatible_with_h264',
      'audio.codec:incompatible_with_webm',
    ]);
    for (const [container, codecs] of Object.entries({
      mp4: ['h264', 'hevc', 'av1'],
      mkv: ['h264', 'hevc', 'av1', 'vp9'],
      webm: ['vp9', 'av1'],
    })) {
      for (const codec of codecs) {
        const audio = container === 'webm' ? { mode: 'copy' } : {};
        expect(expandParams({ video: { codec }, container, audio })).toMatchObject({ ok: true });
      }
    }
  });

  test('subtitle copy is mkv only', () => {
    expect(fieldsOf({ subtitles: 'copy' })).toEqual(['subtitles:copy_requires_mkv']);
    expect(expandParams({ subtitles: 'copy', container: 'mkv' })).toMatchObject({ ok: true });
  });

  test('trim must be ordered and inside the source duration', () => {
    expect(fieldsOf({ trim: { start_ms: 1000, end_ms: 1000 } })).toEqual([
      'trim.end_ms:end_not_after_start',
    ]);
    expect(fieldsOf({ trim: { start_ms: 1000, end_ms: 500 } })).toEqual([
      'trim.end_ms:end_not_after_start',
    ]);
    expect(fieldsOf({ trim: { start_ms: 0, end_ms: 2001 } }, { duration_ms: 2000 })).toEqual([
      'trim.end_ms:end_exceeds_source_duration',
    ]);
    expect(
      expandParams({ trim: { start_ms: 500, end_ms: 2000 } }, { duration_ms: 2000 }),
    ).toMatchObject({ ok: true });
  });

  test('fps, resolution and pixel_format are bounded enums', () => {
    expect(fieldsOf({ video: { fps: 0.05 } })).toEqual(['video.fps:below_minimum']);
    expect(fieldsOf({ video: { fps: 241 } })).toEqual(['video.fps:above_maximum']);
    expect(fieldsOf({ video: { resolution: '480p' } })).toEqual(['video.resolution:not_allowed']);
    expect(fieldsOf({ video: { pixel_format: 'nv12' } })).toEqual([
      'video.pixel_format:not_allowed',
    ]);
    expect(fieldsOf({ video: { codec: 'h264', pixel_format: 'yuv420p10le' } })).toEqual([
      'video.pixel_format:codec_does_not_support_10bit',
    ]);
    expect(
      expandParams({ video: { codec: 'hevc', pixel_format: 'yuv420p10le' }, container: 'mkv' }),
    ).toMatchObject({ ok: true });
  });

  test('hardware acceleration survives expansion; the compiler gates it', () => {
    expect(expandParams({ video: { hwaccel: 'nvenc' } })).toMatchObject({
      ok: true,
      params: { video: { hwaccel: 'nvenc' } },
    });
    expect(expandParams({ video: { hwaccel: 'none' } })).toMatchObject({ ok: true });
  });

  test('tune is only exposed for h264 and hevc', () => {
    expect(
      fieldsOf({ video: { codec: 'av1', advanced: { tune: 'film' } }, container: 'mkv' }),
    ).toEqual(['video.advanced.tune:tune_requires_h264_or_hevc']);
    expect(expandParams({ video: { codec: 'h264', advanced: { tune: 'film' } } })).toMatchObject({
      ok: true,
    });
  });

  test('profile names must exist on the selected encoder', () => {
    // x265 rejects `high` and aborts the process, so it must not compile.
    expect(fieldsOf({ video: { codec: 'hevc', advanced: { profile: 'high' } } })).toEqual([
      'video.advanced.profile:not_supported_by_hevc',
    ]);
    const rejected = expandParams({ video: { codec: 'hevc', advanced: { profile: 'high' } } });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.hint).toContain('main');
    }
    expect(
      expandParams({ video: { codec: 'hevc', advanced: { profile: 'main10' } }, container: 'mkv' }),
    ).toMatchObject({ ok: true });
    expect(expandParams({ video: { codec: 'h264', advanced: { profile: 'high' } } })).toMatchObject(
      {
        ok: true,
      },
    );
    expect(
      expandParams({
        video: { codec: 'vp9', advanced: { profile: '2' } },
        container: 'webm',
        audio: { mode: 'copy' },
      }),
    ).toMatchObject({ ok: true });
    expect(
      fieldsOf({
        video: { codec: 'vp9', advanced: { profile: 'main' } },
        container: 'webm',
        audio: { mode: 'copy' },
      }),
    ).toEqual(['video.advanced.profile:not_supported_by_vp9']);
  });

  test('every problem is reported at once', () => {
    const result = expandParams({
      video: { hwaccel: 'qsv', quality: null },
      subtitles: 'copy',
      trim: { start_ms: 10, end_ms: 5 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.fields.map((field) => field.field)).toEqual(['subtitles', 'trim.end_ms']);
    }
  });
});

describe('canonical params hashing', () => {
  test('keys are sorted at every level and numbers use the shortest form', () => {
    expect(canonicalStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalStringify([3, { z: 1, a: 2 }])).toBe('[3,{"a":2,"z":1}]');
    expect(canonicalStringify({ value: 1.5, neg: -0, text: 'x' })).toBe(
      '{"neg":0,"text":"x","value":1.5}',
    );
    expect(canonicalStringify({ skipped: undefined, kept: null })).toBe('{"kept":null}');
  });

  test('the hash input always carries params_contract', () => {
    const result = expandParams({});
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const text = canonicalParamsJson(result.params);
    expect(text.startsWith(`{"audio":`)).toBe(true);
    expect(text).toContain(`"params_contract":${PARAMS_CONTRACT}`);
    expect(text).toBe(canonicalStringify({ ...result.params, params_contract: PARAMS_CONTRACT }));
  });

  test('equivalent inputs produce one canonical string', () => {
    const explicit = expandParams({
      video: { codec: 'h264', quality: 23 },
      audio: { mode: 'encode', codec: 'aac', bitrate: 128000 },
      container: 'mp4',
      faststart: true,
      subtitles: 'none',
      trim: { start_ms: 0, end_ms: null },
    });
    const implicit = expandParams({});
    expect(explicit.ok && implicit.ok).toBe(true);
    if (explicit.ok && implicit.ok) {
      expect(canonicalParamsJson(explicit.params)).toBe(canonicalParamsJson(implicit.params));
    }
  });

  test('builtin presets expand cleanly and independently of key order', () => {
    const preset = findBuiltinPreset('web-1080p');
    expect(preset).toBeDefined();
    if (!preset) {
      return;
    }
    const forward = expandParams(preset.params);
    const reversed = expandParams(
      JSON.parse(
        JSON.stringify(preset.params, (_key, value) =>
          typeof value === 'object' && value !== null && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).reverse())
            : value,
        ),
      ),
    );
    expect(forward.ok && reversed.ok).toBe(true);
    if (forward.ok && reversed.ok) {
      expect(canonicalParamsJson(forward.params)).toBe(canonicalParamsJson(reversed.params));
    }
    expect(findBuiltinPreset('nope')).toBeUndefined();
  });
});

describe('paramsLabel (docs/spec.md §3.11)', () => {
  const base = { video: { codec: 'h264', quality: null, bitrate: null }, target_size_mb: null };

  test('covers the three compression modes', () => {
    expect(paramsLabel(base)).toBe('H.264 · 默认画质');
    expect(paramsLabel({ ...base, video: { codec: 'h264', quality: 23, bitrate: null } })).toBe(
      'H.264 · CRF 23',
    );
    expect(
      paramsLabel({ ...base, video: { codec: 'hevc', quality: null, bitrate: 2_500_000 } }),
    ).toBe('H.265 · 码率 2.5M');
    expect(
      paramsLabel({ ...base, video: { codec: 'h264', quality: null, bitrate: 8_000_000 } }),
    ).toBe('H.264 · 码率 8M');
    expect(paramsLabel({ ...base, target_size_mb: 500 })).toBe('H.264 · 目标 500MB');
  });

  test('is tolerant of missing or malformed params', () => {
    expect(paramsLabel(null)).toBeNull();
    expect(paramsLabel('nope')).toBeNull();
    expect(paramsLabel({})).toBe('默认画质');
  });
});

describe('video copy mode (docs/spec.md §4.2)', () => {
  test('copy clears rate control and geometry', () => {
    const result = expandParams({ video: { mode: 'copy', codec: 'hevc' }, container: 'mp4' });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.params.video.mode).toBe('copy');
    expect(result.params.video.quality).toBeNull();
    expect(result.params.video.bitrate).toBeNull();
    expect(result.params.video.resolution).toBe('source');
    expect(result.params.target_size_mb).toBeNull();
  });

  test('copy rejects re-encode-only fields with a stable reason', () => {
    const result = expandParams({
      video: { mode: 'copy', quality: 23, resolution: '1080p', fps: 30 },
      target_size_mb: 500,
    });
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const reasons = result.fields.map((field) => `${field.field}:${field.reason}`);
    expect(reasons).toContain('video.quality:not_applicable_when_copy');
    expect(reasons).toContain('video.resolution:not_applicable_when_copy');
    expect(reasons).toContain('video.fps:not_applicable_when_copy');
    expect(reasons).toContain('target_size_mb:not_applicable_when_copy');
  });

  test('paramsLabel names copy and its container', () => {
    expect(paramsLabel({ video: { mode: 'copy', codec: 'h264' }, container: 'mkv' })).toBe(
      '直通 · MKV',
    );
  });
});

describe('audio options (docs/spec.md §4.2)', () => {
  test('expands channels, sample rate and the track index', () => {
    const result = expandParams({
      audio: { channels: 'mono', sample_rate: 48000, track: 2 },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.params.audio).toMatchObject({
      channels: 'mono',
      sample_rate: 48000,
      track: 2,
    });
  });

  test('channels and sample rate are rejected outside encode', () => {
    const result = expandParams({
      audio: { mode: 'copy', channels: 'mono', sample_rate: 48000 },
    });
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    const reasons = result.fields.map((field) => `${field.field}:${field.reason}`);
    expect(reasons).toContain('audio.channels:not_applicable_when_not_encode');
    expect(reasons).toContain('audio.sample_rate:not_applicable_when_not_encode');
  });

  test('a track index with audio none is rejected', () => {
    const result = expandParams({ audio: { mode: 'none', track: 1 } });
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.fields.map((field) => field.reason)).toContain('not_applicable_when_audio_none');
  });
});

describe('target size tolerance (docs/spec.md §4.5)', () => {
  test('deviation is relative and the band is 5%', () => {
    expect(targetSizeDeviation(100 * 1024 * 1024, 100)).toBe(0);
    expect(targetSizeDeviation(110 * 1024 * 1024, 100)).toBeCloseTo(0.1, 6);
    expect(TARGET_SIZE_TOLERANCE_RATIO).toBe(0.05);
  });
});
