import { describe, expect, test } from 'bun:test';
import { inferBitDepth, parseProbeJson, parseRate, parseRatio } from '../src/index';

function videoStream(overrides: Record<string, unknown> = {}) {
  return {
    index: 0,
    codec_type: 'video',
    codec_name: 'h264',
    width: 1920,
    height: 1080,
    pix_fmt: 'yuv420p',
    sample_aspect_ratio: '1:1',
    display_aspect_ratio: '16:9',
    r_frame_rate: '30000/1001',
    avg_frame_rate: '30000/1001',
    color_range: 'tv',
    color_space: 'bt709',
    color_transfer: 'bt709',
    color_primaries: 'bt709',
    ...overrides,
  };
}

function audioStream(overrides: Record<string, unknown> = {}) {
  return {
    index: 1,
    codec_type: 'audio',
    codec_name: 'aac',
    channels: 2,
    sample_rate: '48000',
    bit_rate: '128000',
    tags: { language: 'eng' },
    ...overrides,
  };
}

function probeJson(
  streams: Array<Record<string, unknown>>,
  format: Record<string, unknown> = {},
): unknown {
  return {
    streams,
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '2.500000',
      size: '123456',
      bit_rate: '395000',
      ...format,
    },
  };
}

function factsOf(input: unknown) {
  const result = parseProbeJson(input);
  if (!result.ok) {
    throw new Error(`expected facts, got ${result.error.message}`);
  }
  return result.facts;
}

describe('ffprobe facts', () => {
  test('maps a plain 1080p source and its audio track', () => {
    const facts = factsOf(probeJson([videoStream(), audioStream()]));
    expect(facts).toMatchObject({
      duration_ms: 2500,
      width: 1920,
      height: 1080,
      display_width: 1920,
      display_height: 1080,
      rotation: null,
      sar: '1:1',
      dar: '16:9',
      fps: 29.97,
      avg_fps: 29.97,
      vfr: false,
      pix_fmt: 'yuv420p',
      bit_depth: 8,
      hdr: false,
      video_codec: 'h264',
      subtitle_count: 0,
      container: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 395000,
      size: 123456,
    });
    expect(facts.color).toEqual({
      primaries: 'bt709',
      transfer: 'bt709',
      matrix: 'bt709',
      range: 'tv',
    });
    expect(facts.audio).toEqual([
      { codec: 'aac', channels: 2, sample_rate: 48000, bitrate: 128000, language: 'eng' },
    ]);
  });

  test('rotation from tags swaps display dimensions for 90/270', () => {
    const rotated = factsOf(probeJson([videoStream({ tags: { rotate: '90' } })]));
    expect(rotated.rotation).toBe(90);
    expect(rotated.display_width).toBe(1080);
    expect(rotated.display_height).toBe(1920);
    // Coded dimensions stay as reported.
    expect(rotated.width).toBe(1920);
    expect(rotated.height).toBe(1080);

    const flipped = factsOf(probeJson([videoStream({ tags: { rotate: '270' } })]));
    expect(flipped.rotation).toBe(270);
    expect(flipped.display_width).toBe(1080);
  });

  test('rotation from Display Matrix side data is normalised to clockwise', () => {
    const facts = factsOf(
      probeJson([
        videoStream({
          side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }],
        }),
      ]),
    );
    expect(facts.rotation).toBe(90);
    expect(facts.display_width).toBe(1080);
    expect(facts.display_height).toBe(1920);
  });

  test('a source without rotation keeps display equal to coded dimensions', () => {
    const facts = factsOf(probeJson([videoStream({ tags: { rotate: '0' } })]));
    expect(facts.rotation).toBe(0);
    expect(facts.display_width).toBe(1920);
    expect(facts.display_height).toBe(1080);
  });

  test('VFR is detected from r_frame_rate vs avg_frame_rate', () => {
    const vfr = factsOf(probeJson([videoStream({ r_frame_rate: '30/1', avg_frame_rate: '24/1' })]));
    expect(vfr.fps).toBe(30);
    expect(vfr.avg_fps).toBe(24);
    expect(vfr.vfr).toBe(true);
  });

  test('equal nominal and average rates are not VFR', () => {
    for (const [r, avg] of [
      ['30000/1001', '30000/1001'],
      ['25/1', '25/1'],
      ['24000/1001', '24/1'],
    ]) {
      const facts = factsOf(probeJson([videoStream({ r_frame_rate: r, avg_frame_rate: avg })]));
      expect(facts.vfr).toBe(false);
    }
    const unknown = factsOf(
      probeJson([videoStream({ r_frame_rate: 'N/A', avg_frame_rate: 'N/A' })]),
    );
    expect(unknown.vfr).toBe(false);
    expect(unknown.fps).toBeNull();
    expect(unknown.avg_fps).toBeNull();
  });

  test('SAR and DAR only accept a valid a:b ratio', () => {
    const facts = factsOf(
      probeJson([videoStream({ sample_aspect_ratio: '4:3', display_aspect_ratio: '16:9' })]),
    );
    expect(facts.sar).toBe('4:3');
    expect(facts.dar).toBe('16:9');

    const bad = factsOf(
      probeJson([videoStream({ sample_aspect_ratio: '0:1', display_aspect_ratio: 'N/A' })]),
    );
    expect(bad.sar).toBeNull();
    expect(bad.dar).toBeNull();
    expect(parseRatio('1:0')).toBeNull();
    expect(parseRatio('abc')).toBeNull();
  });

  test('missing fields stay null and nothing is guessed', () => {
    const facts = factsOf(
      probeJson(
        [
          {
            index: 0,
            codec_type: 'video',
          },
        ],
        { duration: 'N/A', size: 'N/A', bit_rate: 'N/A', format_name: undefined },
      ),
    );
    expect(facts.width).toBeNull();
    expect(facts.height).toBeNull();
    expect(facts.display_width).toBeNull();
    expect(facts.rotation).toBeNull();
    expect(facts.fps).toBeNull();
    expect(facts.avg_fps).toBeNull();
    expect(facts.pix_fmt).toBeNull();
    expect(facts.bit_depth).toBeNull();
    expect(facts.video_codec).toBeNull();
    expect(facts.sar).toBeNull();
    expect(facts.dar).toBeNull();
    expect(facts.duration_ms).toBeNull();
    expect(facts.container).toBeNull();
    expect(facts.bitrate).toBeNull();
    expect(facts.size).toBeNull();
    expect(facts.audio).toEqual([]);
    expect(facts.subtitle_count).toBe(0);
    expect(facts.hdr).toBe(false);
  });

  test('duration falls back to the video stream when the format has none', () => {
    const facts = factsOf(
      probeJson([videoStream({ duration: '1.250000' })], { duration: undefined }),
    );
    expect(facts.duration_ms).toBe(1250);
  });

  test('multiple audio tracks keep order, channels, rate and language', () => {
    const facts = factsOf(
      probeJson([
        videoStream(),
        audioStream({
          index: 1,
          codec_name: 'aac',
          channels: 6,
          sample_rate: '48000',
          tags: { language: 'jpn' },
        }),
        audioStream({
          index: 2,
          codec_name: 'opus',
          channels: 2,
          sample_rate: '96000',
          bit_rate: 'N/A',
          tags: {},
        }),
      ]),
    );
    expect(facts.audio).toEqual([
      { codec: 'aac', channels: 6, sample_rate: 48000, bitrate: 128000, language: 'jpn' },
      { codec: 'opus', channels: 2, sample_rate: 96000, bitrate: null, language: null },
    ]);
  });

  test('subtitle streams are counted, not listed', () => {
    const facts = factsOf(
      probeJson([
        videoStream(),
        audioStream(),
        { index: 2, codec_type: 'subtitle', codec_name: 'subrip' },
        { index: 3, codec_type: 'subtitle', codec_name: 'ass' },
      ]),
    );
    expect(facts.subtitle_count).toBe(2);
  });

  test('10-bit and 16-bit pixel formats are reported', () => {
    const tenBit = factsOf(probeJson([videoStream({ pix_fmt: 'yuv420p10le' })]));
    expect(tenBit.bit_depth).toBe(10);
    const p010 = factsOf(probeJson([videoStream({ pix_fmt: 'p010le' })]));
    expect(p010.bit_depth).toBe(10);
    const twelve = factsOf(probeJson([videoStream({ pix_fmt: 'yuv444p12be' })]));
    expect(twelve.bit_depth).toBe(12);
    expect(inferBitDepth('rgb48be')).toBe(16);
    expect(inferBitDepth('yuv420p')).toBe(8);
    expect(inferBitDepth(null)).toBeNull();
  });

  test('HDR is detected from PQ, HLG and BT.2020 markers', () => {
    const pq = factsOf(
      probeJson([
        videoStream({
          color_transfer: 'smpte2084',
          color_primaries: 'bt2020',
          color_space: 'bt2020nc',
        }),
      ]),
    );
    expect(pq.hdr).toBe(true);
    expect(pq.color.transfer).toBe('smpte2084');

    const hlg = factsOf(probeJson([videoStream({ color_transfer: 'arib-std-b67' })]));
    expect(hlg.hdr).toBe(true);

    const bt2020 = factsOf(
      probeJson([
        videoStream({
          pix_fmt: 'yuv420p10le',
          color_transfer: 'bt709',
          color_primaries: 'bt2020',
        }),
      ]),
    );
    expect(bt2020.hdr).toBe(true);

    // BT.2020 primaries at 8-bit are not HDR by themselves (docs/spec.md §4.3).
    const bt2020Sdr = factsOf(
      probeJson([videoStream({ color_transfer: 'bt709', color_primaries: 'bt2020' })]),
    );
    expect(bt2020Sdr.hdr).toBe(false);

    // Mastering-display side data is metadata, never an HDR marker on its own.
    const masteringOnly = factsOf(
      probeJson([
        videoStream({
          side_data_list: [{ side_data_type: 'Mastering display metadata' }],
        }),
      ]),
    );
    expect(masteringOnly.hdr).toBe(false);
    expect(masteringOnly.mastering_display).toBeNull();

    // A DCI-P3-mastered SDR file carries a mastering summary but is not HDR.
    const p3Sdr = factsOf(
      probeJson([
        videoStream({
          side_data_list: [
            {
              side_data_type: 'Mastering display metadata',
              red_x: '0.680000',
              red_y: '0.320000',
              green_x: '0.265000',
              green_y: '0.690000',
              blue_x: '0.150000',
              blue_y: '0.060000',
              white_point_x: '0.312700',
              white_point_y: '0.329000',
              min_luminance: '0.000100',
              max_luminance: '1000.000000',
            },
          ],
        }),
      ]),
    );
    expect(p3Sdr.hdr).toBe(false);
    expect(p3Sdr.mastering_display).toBe('dci-p3, L:1000 nits');
  });

  test('mastering display and MaxCLL side data are summarised into facts', () => {
    const facts = factsOf(
      probeJson([
        videoStream({
          color_transfer: 'smpte2084',
          color_primaries: 'bt2020',
          color_space: 'bt2020nc',
          side_data_list: [
            {
              side_data_type: 'Mastering display metadata',
              red_x: '0.708000',
              red_y: '0.292000',
              green_x: '0.170000',
              green_y: '0.797000',
              blue_x: '0.131000',
              blue_y: '0.046000',
              white_point_x: '0.312700',
              white_point_y: '0.329000',
              min_luminance: '0.000100',
              max_luminance: '1000.000000',
            },
            {
              side_data_type: 'Content light level metadata',
              max_content: '1000',
              max_average: '400',
            },
          ],
        }),
      ]),
    );
    expect(facts.hdr).toBe(true);
    expect(facts.mastering_display).toBe('bt2020, L:1000 nits');
    expect(facts.max_cll).toBe(1000);
  });

  test('non-HDR sources report no mastering summary or MaxCLL', () => {
    const facts = factsOf(probeJson([videoStream(), audioStream()]));
    expect(facts.mastering_display).toBeNull();
    expect(facts.max_cll).toBeNull();
  });

  test('an attached cover art picture is not mistaken for the video stream', () => {
    const facts = factsOf(
      probeJson([
        {
          index: 0,
          codec_type: 'video',
          codec_name: 'mjpeg',
          width: 600,
          height: 600,
          disposition: { attached_pic: 1 },
        },
        videoStream({ index: 1, width: 1280, height: 720 }),
      ]),
    );
    expect(facts.width).toBe(1280);
    expect(facts.height).toBe(720);
    expect(facts.video_codec).toBe('h264');
  });
});

describe('malformed ffprobe payloads', () => {
  test('returns a diagnosable error instead of throwing', () => {
    for (const input of [null, 42, 'nope', {}, { streams: 'nope' }, { streams: [] }]) {
      const result = parseProbeJson(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('input_unreadable');
        expect(result.error.message.length).toBeGreaterThan(0);
      }
    }
  });

  test('stream entries that are not objects are ignored, not fatal', () => {
    const facts = factsOf(probeJson([null as never, videoStream()]));
    expect(facts.width).toBe(1920);
  });

  test('rate and ratio parsers refuse garbage', () => {
    expect(parseRate('30000/1001')).toBe(29.97);
    expect(parseRate('0/0')).toBeNull();
    expect(parseRate('N/A')).toBeNull();
    expect(parseRate('')).toBeNull();
    expect(parseRate(30)).toBeNull();
    expect(parseRatio('0:0')).toBeNull();
    expect(parseRatio('')).toBeNull();
  });
});
