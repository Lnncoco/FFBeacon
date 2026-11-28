import { afterEach, describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import type { FfmpegInfo } from '@ffbeacon/contract';
import { inspectDataSchema } from '@ffbeacon/contract';
import { type InspectIo, inspectFile } from '../src/server/service/inspect';
import { bearer, cleanupAll, makeHarness, readEnvelope, writeTempFile } from './support';

afterEach(cleanupAll);

const ffmpeg: FfmpegInfo = {
  path: 'C:/bin/ffmpeg.exe',
  version: '9.0',
  ffprobe: 'C:/bin/ffprobe.exe',
};

function probeJson(): Record<string, unknown> {
  return {
    streams: [
      {
        index: 0,
        codec_type: 'video',
        codec_name: 'hevc',
        width: 3840,
        height: 2160,
        pix_fmt: 'yuv420p10le',
        color_space: 'bt2020nc',
        color_transfer: 'smpte2084',
        color_primaries: 'bt2020',
        color_range: 'tv',
        side_data_list: [
          {
            side_data_type: 'Mastering display metadata',
            red_x: '0.708000',
            max_luminance: '1000/10000',
          },
          { side_data_type: 'Content light level metadata', max_content: 1000, max_average: 400 },
        ],
      },
      { index: 1, codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: 48000 },
    ],
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '120.5',
      size: '421000000',
      bit_rate: '28000000',
    },
    chapters: [{ id: 0, time_base: '1/1000', start: 0, end: 60000 }],
  };
}

function inspectIo(overrides: Partial<InspectIo> = {}, json: unknown = probeJson()): InspectIo {
  return {
    statFile: () => ({ isFile: true }),
    runProbe: async () => ({
      ok: true,
      exitCode: 0,
      json,
      stderrTail: '',
      timedOut: false,
    }),
    ...overrides,
  };
}

describe('inspectFile', () => {
  test('returns every section from one live ffprobe run', async () => {
    const data = await inspectFile(
      { path: 'D:/v/hdr.mp4', section: [], refresh: false },
      ffmpeg,
      inspectIo(),
    );
    expect(data.path).toBe(resolve('D:/v/hdr.mp4'));
    expect(data.sections.streams).toMatchObject({ count: 2 });
    expect(data.sections.format).toMatchObject({ format_name: 'mov,mp4,m4a,3gp,3g2,mj2' });
    expect(data.sections.chapters).toMatchObject({ count: 1 });

    // HDR summarizes ffprobe's own color and side-data fields, not our facts.
    const hdr = data.sections.hdr as Record<string, unknown>;
    expect(hdr.hdr).toBe(true);
    expect(hdr.color).toMatchObject({ color_transfer: 'smpte2084', color_primaries: 'bt2020' });
    expect((hdr.side_data_list as unknown[]).length).toBe(2);
  });

  test('an SDR source is marked not-hdr without side data', async () => {
    const json = probeJson();
    const video = (json.streams as Array<Record<string, unknown>>)[0]!;
    video.color_transfer = 'bt709';
    video.color_primaries = 'bt709';
    video.color_space = 'bt709';
    delete video.side_data_list;
    const data = await inspectFile(
      { path: 'D:/v/sdr.mp4', section: [], refresh: false },
      ffmpeg,
      inspectIo({}, json),
    );
    expect((data.sections.hdr as Record<string, unknown>).hdr).toBe(false);
  });

  test('requested sections limit the output', async () => {
    const data = await inspectFile(
      { path: 'D:/v/hdr.mp4', section: ['format', 'hdr'], refresh: false },
      ffmpeg,
      inspectIo(),
    );
    expect(Object.keys(data.sections).sort()).toEqual(['format', 'hdr']);
  });

  test('a section ffprobe cannot answer is missing, never an error', async () => {
    const json = probeJson();
    delete json.chapters;
    const data = await inspectFile(
      { path: 'D:/v/hdr.mp4', section: [], refresh: false },
      ffmpeg,
      inspectIo({}, json),
    );
    expect(data.sections.chapters).toBeUndefined();
    expect(data.sections.streams).toBeDefined();
  });

  test('an unreadable path is input_unreadable', async () => {
    const io = inspectIo({ statFile: () => null });
    await expect(
      inspectFile({ path: 'D:/v/gone.mp4', section: [], refresh: false }, ffmpeg, io),
    ).rejects.toMatchObject({ code: 'input_unreadable' });
  });

  test('a missing ffprobe is ffmpeg_missing', async () => {
    await expect(
      inspectFile(
        { path: 'D:/v/hdr.mp4', section: [], refresh: false },
        { ...ffmpeg, ffprobe: null },
        inspectIo(),
      ),
    ).rejects.toMatchObject({ code: 'ffmpeg_missing' });
  });

  test('a failing probe is input_unreadable with the stderr tail', async () => {
    const io = inspectIo({
      runProbe: async () => ({
        ok: false,
        exitCode: 1,
        json: null,
        stderrTail: 'Invalid data',
        timedOut: false,
      }),
    });
    await expect(
      inspectFile({ path: 'D:/v/broken.mp4', section: [], refresh: false }, ffmpeg, io),
    ).rejects.toMatchObject({ code: 'input_unreadable', details: { stderr: 'Invalid data' } });
  });
});

describe('GET /api/inspect', () => {
  test('serves the requested sections and never writes the media table', async () => {
    const harness = makeHarness({ ffmpeg, deps: { inspectIo: inspectIo() } });
    const file = writeTempFile(harness.root, 'clip.mp4', 'x');
    const before =
      harness.ctx.db.query<{ total: number }, []>('SELECT COUNT(*) AS total FROM media').get()
        ?.total ?? 0;

    const query = new URLSearchParams({ path: file, section: 'hdr' });
    const response = await harness.app.request(`/api/inspect?${query.toString()}`, {
      headers: bearer,
    });
    expect(response.status).toBe(200);
    const data = inspectDataSchema.parse((await readEnvelope(response)).data);
    expect(data.path).toBe(file);
    expect(Object.keys(data.sections)).toEqual(['hdr']);
    expect((data.sections.hdr as Record<string, unknown>).hdr).toBe(true);

    const after =
      harness.ctx.db.query<{ total: number }, []>('SELECT COUNT(*) AS total FROM media').get()
        ?.total ?? 0;
    expect(after).toBe(before);
  });

  test('a missing path parameter is parameter_invalid', async () => {
    const harness = makeHarness({ ffmpeg });
    const response = await harness.app.request('/api/inspect', { headers: bearer });
    expect(response.status).toBe(400);
    expect((await readEnvelope(response)).error?.code).toBe('parameter_invalid');
  });

  test('an unauthenticated call is rejected', async () => {
    const harness = makeHarness({ ffmpeg });
    const response = await harness.app.request(
      `/api/inspect?path=${encodeURIComponent(join(harness.root, 'clip.mp4'))}`,
    );
    expect(response.status).toBe(401);
    expect((await readEnvelope(response)).error?.code).toBe('unauthorized');
  });
});
