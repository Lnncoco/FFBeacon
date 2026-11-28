import { afterEach, describe, expect, test } from 'bun:test';
import { statSync, writeFileSync } from 'node:fs';
import type { DoctorData } from '@ffbeacon/contract';
import { SUGGEST_VERSION, suggestDataSchema } from '@ffbeacon/contract';
import { insertPreset } from '../src/server/repo/presets';
import { doctorCacheKey, doctorCachePath } from '../src/server/service/doctor';
import type { ProbeIo } from '../src/server/service/probe';
import {
  bearer,
  cleanupAll,
  type Harness,
  insertTestMedia,
  makeHarness,
  readEnvelope,
  writeTempFile,
} from './support';

afterEach(cleanupAll);

async function postSuggest(
  harness: Harness,
  body: unknown,
  headers: Record<string, string> = bearer,
): Promise<Response> {
  return harness.app.request('/api/suggest', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function ffmpegInfo(): { path: string; version: string; ffprobe: null } {
  return { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null };
}

function writeDoctorCache(
  root: string,
  ffmpeg: { path: string | null; version: string | null },
  digest: string,
): void {
  const now = Date.now();
  const data: DoctorData = {
    ffmpeg: { path: ffmpeg.path ?? '', version: ffmpeg.version },
    os: `${process.platform}-${process.arch}`,
    capability_digest: digest,
    verified_at: new Date(now).toISOString(),
    expires_at: new Date(now + 60_000).toISOString(),
    cached: false,
    hwaccels: [],
    // None of the preferred suggest encoders verified; svt-av1 is not preferred.
    encoders: [
      {
        name: 'libsvtav1',
        codec: 'av1',
        hwaccel: 'none',
        present: true,
        verified: true,
        quality_option: '-crf',
        quality_range: { min: 0, max: 63 },
        speed_map: {
          fastest: '8',
          fast: '7',
          medium: '6',
          slow: '4',
          slowest: '2',
        },
        containers: ['mp4', 'mkv', 'webm'],
        error: null,
      },
    ],
    filters: [{ name: 'scale', present: true }],
  };
  const key = doctorCacheKey(
    { path: ffmpeg.path ?? '', version: ffmpeg.version },
    `${process.platform}-${process.arch}`,
    0,
  );
  writeFileSync(doctorCachePath(root), JSON.stringify({ key, data }));
}

function probeIoFor(): ProbeIo {
  return {
    statFile(path) {
      try {
        const stats = statSync(path);
        return {
          size: stats.size,
          mtimeMs: Math.round(stats.mtimeMs),
          isFile: stats.isFile(),
          realPath: path,
        };
      } catch {
        return null;
      }
    },
    hashFile: async () => 'b'.repeat(64),
    runProbe: async () => ({
      ok: true,
      exitCode: 0,
      json: {
        streams: [
          {
            index: 0,
            codec_type: 'video',
            codec_name: 'h264',
            width: 1920,
            height: 1080,
            pix_fmt: 'yuv420p',
            sample_aspect_ratio: '1:1',
            r_frame_rate: '30/1',
            avg_frame_rate: '30/1',
          },
        ],
        format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '2.0', size: '250000' },
      },
      stderrTail: '',
      timedOut: false,
    }),
    now: () => Date.UTC(2026, 10, 19),
  };
}

describe('POST /api/suggest', () => {
  test('returns three quality tiers with honest estimates', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo() });
    const media = insertTestMedia(harness);

    const response = await postSuggest(harness, { media_id: media.id });
    expect(response.status).toBe(200);
    const data = suggestDataSchema.parse((await readEnvelope(response)).data);
    expect(data.media_id).toBe(media.id);
    expect(data.estimated).toBe(true);
    expect(data.suggest_version).toBe(SUGGEST_VERSION);
    expect(data.target_size_mb).toBeNull();
    expect(data.tiers.map((tier) => tier.tier)).toEqual(['quality', 'balanced', 'small']);

    for (const tier of data.tiers) {
      expect(tier.params.video.codec).toBe('h264');
      expect(tier.params.container).toBe('mp4');
      expect(tier.estimated_output_mb).not.toBeNull();
      expect(tier.estimated_seconds).not.toBeNull();
      expect(tier.reason.length).toBeGreaterThan(0);
    }
    expect(data.tiers[0]?.params.video.quality).toBe(18);
    expect(data.tiers[1]?.params.video.quality).toBe(23);
    expect(data.tiers[2]?.params.video.quality).toBe(28);

    const estimates = data.tiers.map((tier) => tier.estimated_output_mb ?? 0);
    expect(estimates[0]! > estimates[1]!).toBe(true);
    expect(estimates[1]! > estimates[2]!).toBe(true);
    expect(data.tiers.every((tier) => tier.reason.includes('CRF'))).toBe(true);
  });

  test('a target size switches to two-pass tiers and ignores quality flags', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo() });
    const media = insertTestMedia(harness);

    const response = await postSuggest(harness, { media_id: media.id, target_size_mb: 100 });
    const data = suggestDataSchema.parse((await readEnvelope(response)).data);
    expect(data.target_size_mb).toBe(100);
    expect(data.tiers.map((tier) => tier.params.target_size_mb)).toEqual([125, 100, 70]);
    expect(data.tiers.every((tier) => tier.params.video.quality === null)).toBe(true);
    expect(data.tiers.every((tier) => tier.reason.includes('Two-pass'))).toBe(true);
    expect(data.tiers.every((tier) => tier.estimated_output_mb !== null)).toBe(true);
  });

  test('a preset anchors the quality ladder without losing its video fields', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo() });
    const media = insertTestMedia(harness);
    const now = '2026-11-19T00:00:00.000Z';
    insertPreset(harness.ctx.db, 1, {
      id: 'p_mine',
      name: 'My Anchor',
      description: '',
      params_json: JSON.stringify({ video: { quality: 20, speed: 'slow' } }),
      builtin: false,
      created_at: now,
      updated_at: now,
    });

    // Preset names are matched case-insensitively (docs/spec.md §4.8).
    const response = await postSuggest(harness, { media_id: media.id, preset: 'my anchor' });
    const data = suggestDataSchema.parse((await readEnvelope(response)).data);
    expect(data.tiers.map((tier) => tier.params.video.quality)).toEqual([15, 20, 25]);
    expect(data.tiers.every((tier) => tier.params.video.speed === 'slow')).toBe(true);
  });

  test('an unknown preset is a not_found error', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo() });
    const media = insertTestMedia(harness);

    const response = await postSuggest(harness, { media_id: media.id, preset: 'nope' });
    expect(response.status).toBe(404);
    const body = await readEnvelope(response);
    expect(body.error?.code).toBe('not_found');
    expect(body.error?.details.reason).toBe('preset_not_found');
  });

  test('no verified preferred encoder is an encoder_missing error', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo() });
    writeDoctorCache(harness.root, harness.ctx.ffmpeg, 'a'.repeat(64));
    const media = insertTestMedia(harness);

    const response = await postSuggest(harness, { media_id: media.id });
    expect(response.status).toBe(409);
    const body = await readEnvelope(response);
    expect(body.error?.code).toBe('encoder_missing');
    expect(body.error?.details.encoders).toEqual(['libx264', 'libx265', 'h264_nvenc']);
  });

  test('media without usable facts is rejected', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo() });
    const media = insertTestMedia(harness);
    harness.ctx.db.run('UPDATE media SET facts_json = ? WHERE id = ?', ['', media.id]);

    const response = await postSuggest(harness, { media_id: media.id });
    expect(response.status).toBe(400);
    const body = await readEnvelope(response);
    expect(body.error?.code).toBe('input_unreadable');
    expect(body.error?.details.reason).toBe('media_facts_missing');
  });

  test('a source path is probed and cached like trial --source', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: 'C:/bin/ffprobe.exe' },
      deps: { probeIo: probeIoFor() },
    });
    const file = writeTempFile(harness.root, 'clip.mp4', 'x');

    const response = await postSuggest(harness, { source: file });
    expect(response.status).toBe(200);
    const data = suggestDataSchema.parse((await readEnvelope(response)).data);
    expect(data.media_id).not.toBeNull();
    expect(data.estimated).toBe(true);

    // A second call hits the media cache and returns the same media row.
    const again = suggestDataSchema.parse(
      (await readEnvelope(await postSuggest(harness, { source: file }))).data,
    );
    expect(again.media_id).toBe(data.media_id);
  });

  test('exactly one of media_id and source is required', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo() });

    const neither = await postSuggest(harness, {});
    expect(neither.status).toBe(400);
    expect((await readEnvelope(neither)).error?.code).toBe('parameter_invalid');

    const both = await postSuggest(harness, { media_id: 'm_x', source: 'C:/v.mp4' });
    expect(both.status).toBe(400);
    expect((await readEnvelope(both)).error?.code).toBe('parameter_invalid');
  });

  test('an unknown media id is a not_found error', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo() });

    const response = await postSuggest(harness, { media_id: 'm_missing' });
    expect(response.status).toBe(404);
    expect((await readEnvelope(response)).error?.code).toBe('not_found');
  });

  test('the endpoint requires the bearer token like other writes', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo() });

    const response = await postSuggest(harness, {}, {});
    expect(response.status).toBe(401);
    expect((await readEnvelope(response)).error?.code).toBe('unauthorized');
  });
});
