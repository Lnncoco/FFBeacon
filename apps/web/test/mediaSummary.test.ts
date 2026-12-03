import { describe, expect, test } from 'bun:test';
import type { MediaFacts } from '@ffbeacon/contract';
import type { MediaItem } from '../src/hooks/useMediaProbe';
import { assessMediaCompression, summarizeItems } from '../src/lib/mediaSummary';

const facts: MediaFacts = {
  duration_ms: 1000,
  width: 1280,
  height: 720,
  display_width: 1280,
  display_height: 720,
  rotation: null,
  sar: '1:1',
  dar: '16:9',
  fps: 30,
  avg_fps: 30,
  vfr: false,
  pix_fmt: 'yuv420p',
  bit_depth: 8,
  hdr: false,
  color: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', range: 'tv' },
  mastering_display: null,
  max_cll: null,
  video_codec: 'h264',
  audio: [{ codec: 'aac', channels: 2, sample_rate: 48000, bitrate: 128000, language: null }],
  subtitle_count: 0,
  container: 'mp4',
  bitrate: 1200000,
  size: 100,
};

function item(overrides: Partial<MediaItem>): MediaItem {
  return {
    path: 'D:/a.mp4',
    name: 'a.mp4',
    size: 100,
    probe: { status: 'ready', data: { media_id: 'm_1', cached: false, facts } },
    ...overrides,
  };
}

describe('batch summary', () => {
  test('sums ready items and marks partial totals', () => {
    const summary = summarizeItems([
      item({}),
      item({ path: 'D:/b.mp4', size: null, probe: { status: 'probing' } }),
      item({ path: 'D:/c.mp4', size: 200, probe: { status: 'error', error: {} as never } }),
    ]);
    expect(summary).toMatchObject({
      files: 3,
      ready: 1,
      failed: 1,
      durationMs: 1000,
      durationPartial: true,
      bytes: 300,
      bytesPartial: true,
    });
    expect(summary.facts).toHaveLength(1);
  });

  test('an empty batch has null totals rather than zeros', () => {
    expect(summarizeItems([])).toMatchObject({
      files: 0,
      durationMs: null,
      bytes: null,
      durationPartial: false,
      bytesPartial: false,
    });
  });

  test('assessMediaCompression evaluates bpp and legacy codecs', () => {
    expect(assessMediaCompression({ ...facts, bitrate: 8_000_000 })).toMatchObject({
      advice: 'high_gain',
    });
    expect(assessMediaCompression({ ...facts, bitrate: 300_000 })).toMatchObject({
      advice: 'already_compact',
    });
    expect(
      assessMediaCompression({ ...facts, video_codec: 'rv40', bitrate: 500_000 }),
    ).toMatchObject({
      advice: 'legacy_format',
    });
  });
});
