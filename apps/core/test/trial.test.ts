import { afterEach, describe, expect, test } from 'bun:test';
import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DoctorData } from '@ffbeacon/contract';
import {
  PARAMS_CONTRACT,
  SUGGEST_VERSION,
  taskDetailSchema,
  trialPreviewDataSchema,
  trialResponseSchema,
} from '@ffbeacon/contract';
import { doctorCacheKey, doctorCachePath } from '../src/server/service/doctor';
import type { ProbeIo } from '../src/server/service/probe';
import {
  bearer,
  cleanupAll,
  type Harness,
  insertTestMedia,
  makeHarness,
  readEnvelope,
} from './support';

afterEach(cleanupAll);

async function postTrial(
  harness: Harness,
  body: unknown,
  headers: Record<string, string> = bearer,
): Promise<Response> {
  return harness.app.request('/api/trial', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function postPreview(
  harness: Harness,
  body: unknown,
  headers: Record<string, string> = bearer,
): Promise<Response> {
  return harness.app.request('/api/trial/preview', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function countTasks(harness: Harness): number {
  return (
    harness.ctx.db.query<{ total: number }, []>('SELECT COUNT(*) AS total FROM tasks').get()
      ?.total ?? 0
  );
}

async function detailOf(harness: Harness, id: string) {
  const response = await harness.app.request(`/api/tasks/${id}`, { headers: bearer });
  const envelope = await readEnvelope(response);
  return taskDetailSchema.parse(envelope.data);
}

function probeFixture(): unknown {
  return {
    streams: [
      {
        index: 0,
        codec_type: 'video',
        codec_name: 'h264',
        width: 1920,
        height: 1080,
        pix_fmt: 'yuv420p',
        sample_aspect_ratio: '1:1',
        display_aspect_ratio: '16:9',
        r_frame_rate: '30/1',
        avg_frame_rate: '30/1',
      },
    ],
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '2.0',
      size: '250000',
      bit_rate: '1000000',
    },
  };
}

function probeIo(): ProbeIo {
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
      json: probeFixture(),
      stderrTail: '',
      timedOut: false,
    }),
    now: () => Date.UTC(2026, 10, 19),
  };
}

function writeDoctorCache(
  root: string,
  ffmpeg: { path: string; version: string | null },
  digest: string,
  filters: Array<{ name: string; present: boolean }> = [
    { name: 'scale', present: true },
    { name: 'setsar', present: true },
    { name: 'fps', present: true },
  ],
): void {
  const now = Date.now();
  const data: DoctorData = {
    ffmpeg: { path: ffmpeg.path, version: ffmpeg.version },
    os: `${process.platform}-${process.arch}`,
    capability_digest: digest,
    verified_at: new Date(now).toISOString(),
    expires_at: new Date(now + 60_000).toISOString(),
    cached: false,
    hwaccels: ['cuda'],
    encoders: [
      {
        name: 'h264_nvenc',
        codec: 'h264',
        hwaccel: 'nvenc',
        present: true,
        verified: true,
        quality_option: '-cq',
        quality_range: { min: 0, max: 51 },
        speed_map: {
          fastest: 'p1',
          fast: 'p3',
          medium: 'p4',
          slow: 'p6',
          slowest: 'p7',
        },
        containers: ['mp4', 'mkv'],
        error: null,
      },
    ],
    filters,
  };
  const key = doctorCacheKey(ffmpeg, `${process.platform}-${process.arch}`, 0);
  writeFileSync(doctorCachePath(root), JSON.stringify({ key, data }));
}

describe('POST /api/trial', () => {
  test('creates a queued trial with compiled argv and a stable params hash', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const response = await postTrial(harness, { media_id: media.id, params: {} });
    expect(response.status).toBe(201);
    const envelope = await readEnvelope(response);
    const data = trialResponseSchema.parse(envelope.data);
    expect(data.media_id).toBe(media.id);
    expect(data.tasks).toHaveLength(1);
    expect(data.tasks[0]?.status).toBe('queued');
    expect(data.tasks[0]?.reused_from).toBeNull();

    const detail = await detailOf(harness, data.tasks[0]!.id);
    expect(detail.summary.kind).toBe('trial');
    expect(detail.argv).toContain('-i');
    expect(detail.argv).toContain(media.path);
    expect(detail.argv).toContain('libx264');
    expect(detail.argv).toContain('-crf');
    expect(detail.argv).toContain('+faststart');
    expect(detail.output_path).toContain(join('tmp', 'trials'));
    expect(detail.params_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(detail.params_contract).toBe(PARAMS_CONTRACT);
    expect(detail.params).toMatchObject({
      video: { codec: 'h264', quality: 23, bitrate: null },
      container: 'mp4',
    });
    expect(detail.compiled?.encoder).toBe('libx264');
    expect(detail.compiled?.quality_value).toBe(23);
    expect(detail.build.created?.version).toBe('0.2.0');
    expect(detail.build.created?.commit).toBe('test-commit');
    expect(detail.build.created?.boot_id).toBe('boot-api-test');
    expect(detail.build.runner).toBeNull();
  });

  test('a verified hardware snapshot compiles hwaccel and stores its digest', async () => {
    const harness = makeHarness();
    const ffmpeg = {
      path: join(harness.root, 'bin', 'ffmpeg.exe'),
      version: '9.0',
      ffprobe: null,
    };
    harness.ctx.ffmpeg = ffmpeg;
    const media = insertTestMedia(harness);
    const digest = 'd'.repeat(64);
    writeDoctorCache(harness.root, ffmpeg, digest);

    const response = await postTrial(harness, {
      media_id: media.id,
      params: { video: { hwaccel: 'nvenc' } },
    });
    expect(response.status).toBe(201);
    const data = trialResponseSchema.parse((await readEnvelope(response)).data);
    const detail = await detailOf(harness, data.tasks[0]!.id);
    expect(detail.compiled).toMatchObject({
      encoder: 'h264_nvenc',
      quality_option: '-cq',
      capability_digest: digest,
    });
    expect(detail.argv).toContain('h264_nvenc');
    expect(detail.argv).toContain('-cq');
  });

  test('hardware without a capability snapshot is rejected', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const response = await postTrial(harness, {
      media_id: media.id,
      params: { video: { hwaccel: 'nvenc' } },
    });
    expect(response.status).toBe(409);
    const body = await readEnvelope(response);
    expect(body.error?.code).toBe('encoder_missing');
    expect(body.error?.details.encoder).toBe('h264_nvenc');
  });

  test('a snapshot without scale rejects a resized trial with filter_missing', async () => {
    const harness = makeHarness();
    const ffmpeg = {
      path: join(harness.root, 'bin', 'ffmpeg.exe'),
      version: '9.0',
      ffprobe: null,
    };
    harness.ctx.ffmpeg = ffmpeg;
    const media = insertTestMedia(harness);
    writeDoctorCache(harness.root, ffmpeg, 'e'.repeat(64), [
      { name: 'scale', present: false },
      { name: 'setsar', present: true },
      { name: 'fps', present: true },
    ]);

    const response = await postTrial(harness, {
      media_id: media.id,
      params: { video: { resolution: '720p' } },
    });
    expect(response.status).toBe(409);
    const body = await readEnvelope(response);
    expect(body.error?.code).toBe('filter_missing');
    expect(body.error?.details.filter).toBe('scale');
    expect(countTasks(harness)).toBe(0);
  });

  test('dedupe reuses a done trial only when the comparison context matches', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const first = trialResponseSchema.parse(
      (
        await readEnvelope(
          await postTrial(harness, { media_id: media.id, params: {}, dedupe: true }),
        )
      ).data,
    );
    const firstId = first.tasks[0]!.id;
    const metricsFor = (chain: string, measured: boolean): string =>
      JSON.stringify({
        output_bytes: 1234,
        bitrate_kbps: 5,
        ssim: measured ? 0.98 : null,
        psnr: measured ? 40 : null,
        reference: measured
          ? {
              measure_ctx: {
                version: 1,
                sample_ranges: [{ start_ms: 0, end_ms: null }],
                reference_chain: chain,
              },
            }
          : {},
        target_hit: null,
        measured_at: measured ? '2026-11-23T00:00:00.000Z' : null,
      });
    harness.ctx.db.run(
      "UPDATE tasks SET status = 'done', output_bytes = 1234, metrics_json = ? WHERE id = ?",
      [metricsFor('format=yuv420p', false), firstId],
    );

    const detail = await detailOf(harness, firstId);
    expect(detail.summary.status).toBe('done');
    expect(detail.summary.ssim).toBeNull();
    expect(detail.metrics?.psnr).toBeNull();

    // A plain request reuses the plain done row.
    const reused = trialResponseSchema.parse(
      (
        await readEnvelope(
          await postTrial(harness, { media_id: media.id, params: {}, dedupe: true }),
        )
      ).data,
    );
    expect(reused.tasks).toEqual([{ id: firstId, status: 'done', reused_from: firstId }]);
    expect(countTasks(harness)).toBe(1);

    // A measured row is never reused for a plain request (docs/spec.md §3.8).
    harness.ctx.db.run('UPDATE tasks SET metrics_json = ? WHERE id = ?', [
      metricsFor('format=yuv420p', true),
      firstId,
    ]);
    const fresh = trialResponseSchema.parse(
      (
        await readEnvelope(
          await postTrial(harness, { media_id: media.id, params: {}, dedupe: true }),
        )
      ).data,
    );
    expect(fresh.tasks[0]?.reused_from).toBeNull();
    expect(fresh.tasks[0]?.status).toBe('queued');
    expect(countTasks(harness)).toBe(2);

    // A measured request reuses the measured row with the same reference chain.
    const measured = trialResponseSchema.parse(
      (
        await readEnvelope(
          await postTrial(harness, {
            media_id: media.id,
            params: {},
            dedupe: true,
            metrics: true,
          }),
        )
      ).data,
    );
    expect(measured.tasks).toEqual([{ id: firstId, status: 'done', reused_from: firstId }]);
    expect(countTasks(harness)).toBe(2);

    // Same hash and fingerprint, different reference chain: not a reuse.
    harness.ctx.db.run('UPDATE tasks SET metrics_json = ? WHERE id = ?', [
      metricsFor('fps=30,format=yuv420p', true),
      firstId,
    ]);
    const otherChain = trialResponseSchema.parse(
      (
        await readEnvelope(
          await postTrial(harness, {
            media_id: media.id,
            params: {},
            dedupe: true,
            metrics: true,
          }),
        )
      ).data,
    );
    expect(otherChain.tasks[0]?.reused_from).toBeNull();
    expect(otherChain.tasks[0]?.status).toBe('queued');
    expect(countTasks(harness)).toBe(3);

    // Same metrics, but the stored capability digest differs from this probe: not a reuse.
    harness.ctx.db.run('UPDATE tasks SET compile_meta_json = ? WHERE id = ?', [
      JSON.stringify({ capability_digest: 'c'.repeat(64) }),
      firstId,
    ]);
    const otherDigest = trialResponseSchema.parse(
      (
        await readEnvelope(
          await postTrial(harness, {
            media_id: media.id,
            params: {},
            dedupe: true,
            metrics: true,
          }),
        )
      ).data,
    );
    expect(otherDigest.tasks[0]?.reused_from).toBeNull();
    expect(countTasks(harness)).toBe(4);
  });

  test('a batch shares one group and survives an unrelated invalid request', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const response = await postTrial(harness, {
      media_id: media.id,
      params: [{ video: { quality: 20 } }, { video: { codec: 'hevc', quality: 28 } }],
    });
    expect(response.status).toBe(201);
    const envelope = await readEnvelope(response);
    const data = trialResponseSchema.parse(envelope.data);
    expect(data.tasks).toHaveLength(2);
    expect(new Set(data.tasks.map((task) => task.id)).size).toBe(2);

    const first = await detailOf(harness, data.tasks[0]!.id);
    const second = await detailOf(harness, data.tasks[1]!.id);
    expect(first.summary.group_id).toBe(data.group_id);
    expect(second.summary.group_id).toBe(data.group_id);
    expect(first.summary.group_id).toBe(second.summary.group_id);

    const bad = await postTrial(harness, {
      media_id: media.id,
      params: [{ video: { quality: 20 } }, { video: { quality: 20, bitrate: 2_000_000 } }],
    });
    expect(bad.status).toBe(400);
    const badEnvelope = await readEnvelope(bad);
    expect(badEnvelope.error?.code).toBe('parameter_invalid');
    expect(badEnvelope.error?.details).toMatchObject({
      fields: [{ field: 'video.quality', reason: 'quality_and_bitrate_exclusive' }],
    });

    // The invalid batch wrote nothing: the group still has exactly two rows.
    const list = await harness.app.request(`/api/tasks?group=${data.group_id}`, {
      headers: bearer,
    });
    const listEnvelope = await readEnvelope(list);
    expect((listEnvelope.data as { tasks: unknown[] }).tasks).toHaveLength(2);
  });

  test('a mid-batch insert failure leaves no rows queued', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);
    // One existing row makes "the second insert of the batch" deterministic: the
    // trigger aborts as soon as a second row would exist.
    harness.ctx.db.run(
      `INSERT INTO tasks (id, seq, kind, status, created_at)
       VALUES ('t_seed', 0, 'trial', 'done', '2026-11-19T00:00:00.000Z')`,
    );
    harness.ctx.db.run(
      `CREATE TRIGGER fail_second_insert BEFORE INSERT ON tasks
       WHEN (SELECT COUNT(*) FROM tasks) >= 2
       BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    );

    const response = await postTrial(harness, {
      media_id: media.id,
      params: [{ video: { quality: 20 } }, { video: { codec: 'hevc', quality: 28 } }],
    });
    expect(response.ok).toBe(false);

    const count = harness.ctx.db
      .query<{ total: number }, []>('SELECT COUNT(*) AS total FROM tasks')
      .get();
    // The first insert was rolled back with the failed one.
    expect(count?.total).toBe(1);
  });

  test('a preset and its expanded params produce the same params_hash', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const fromPreset = await postTrial(harness, { media_id: media.id, preset: 'web-1080p' });
    const fromParams = await postTrial(harness, {
      media_id: media.id,
      params: {
        video: { codec: 'h264', quality: 23, speed: 'medium', resolution: '1080p' },
        audio: { mode: 'encode', codec: 'aac', bitrate: 128000 },
        container: 'mp4',
        faststart: true,
        subtitles: 'none',
      },
    });
    expect(fromPreset.status).toBe(201);
    expect(fromParams.status).toBe(201);

    const presetData = trialResponseSchema.parse((await readEnvelope(fromPreset)).data);
    const paramsData = trialResponseSchema.parse((await readEnvelope(fromParams)).data);
    const presetDetail = await detailOf(harness, presetData.tasks[0]!.id);
    const paramsDetail = await detailOf(harness, paramsData.tasks[0]!.id);
    expect(presetDetail.params_hash).toBe(paramsDetail.params_hash);
    expect(presetDetail.params).toEqual(paramsDetail.params);
  });

  test('an unknown preset is not_found and writes nothing', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const response = await postTrial(harness, { media_id: media.id, preset: 'nope' });
    expect(response.status).toBe(404);
    const envelope = await readEnvelope(response);
    expect(envelope.error?.code).toBe('not_found');
  });

  test('an unknown media id is not_found', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const response = await postTrial(harness, { media_id: 'm_missing', params: {} });
    expect(response.status).toBe(404);
  });

  test('requires auth and validates the request body', async () => {
    const harness = makeHarness();
    const noAuth = await postTrial(harness, { media_id: 'm_x', params: {} }, {});
    expect(noAuth.status).toBe(401);

    const media = insertTestMedia(harness);
    const missingParams = await postTrial(harness, { media_id: media.id });
    expect(missingParams.status).toBe(400);

    const twoSources = await postTrial(harness, {
      media_id: media.id,
      source: join(harness.root, 'a.mp4'),
      params: {},
    });
    expect(twoSources.status).toBe(400);
  });

  test('--source probes synchronously and returns the media id', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: 'C:/bin/ffprobe.exe' },
      deps: { probeIo: probeIo() },
    });
    const source = join(harness.root, 'clip.mp4');
    writeFileSync(source, 'not really a video');

    const response = await postTrial(harness, { source, params: {} });
    expect(response.status).toBe(201);
    const data = trialResponseSchema.parse((await readEnvelope(response)).data);
    expect(data.media_id).toStartWith('m_');
    expect(data.tasks[0]?.status).toBe('queued');
  });

  test('a relative --source is rejected instead of resolved against the server cwd', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: 'C:/bin/ffprobe.exe' },
      deps: { probeIo: probeIo() },
    });
    const response = await postTrial(harness, { source: 'clip.mp4', params: {} });
    expect(response.status).toBe(400);
    const envelope = await readEnvelope(response);
    expect(envelope.error?.details).toMatchObject({
      fields: [{ field: 'path', reason: 'not_absolute' }],
    });
  });
});

describe('POST /api/trial/preview', () => {
  test('returns the compiled plan without writing a task row', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const previewResponse = await postPreview(harness, { media_id: media.id, params: {} });
    expect(previewResponse.status).toBe(200);
    const preview = trialPreviewDataSchema.parse((await readEnvelope(previewResponse)).data);
    expect(preview.media_id).toBe(media.id);
    expect(preview.items).toHaveLength(1);
    const item = preview.items[0]!;
    expect(item.argv).toContain('libx264');
    expect(item.argv.at(-1)).toContain(join('tmp', 'trials', 'preview.mp4'));
    expect(item.params).toMatchObject({ video: { codec: 'h264', quality: 23 } });
    expect(item.compiled.encoder).toBe('libx264');
    expect(item.params_hash).toMatch(/^[0-9a-f]{64}$/);

    const count = harness.ctx.db
      .query<{ total: number }, []>('SELECT COUNT(*) AS total FROM tasks')
      .get();
    expect(count?.total).toBe(0);

    // The enqueue runs the same command apart from the minted output path, and
    // hashes the same expanded params.
    const created = await postTrial(harness, { media_id: media.id, params: {} });
    const data = trialResponseSchema.parse((await readEnvelope(created)).data);
    const detail = await detailOf(harness, data.tasks[0]!.id);
    expect(detail.argv.slice(0, -1)).toEqual(item.argv.slice(0, -1));
    expect(detail.params_hash).toBe(item.params_hash);
  });

  test('previews every item of a batch and rejects an invalid one without writes', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const batch = await postPreview(harness, {
      media_id: media.id,
      params: [{ video: { quality: 20 } }, { video: { codec: 'hevc', quality: 28 } }],
    });
    expect(batch.status).toBe(200);
    const data = trialPreviewDataSchema.parse((await readEnvelope(batch)).data);
    expect(data.items).toHaveLength(2);
    expect(data.items[1]?.compiled.encoder).toBe('libx265');
    expect(data.items[0]?.params_hash).not.toBe(data.items[1]?.params_hash);

    const bad = await postPreview(harness, {
      media_id: media.id,
      params: { video: { quality: 20, bitrate: 2_000_000 } },
    });
    expect(bad.status).toBe(400);
    const envelope = await readEnvelope(bad);
    expect(envelope.error?.details).toMatchObject({
      fields: [{ field: 'video.quality', reason: 'quality_and_bitrate_exclusive' }],
    });

    const count = harness.ctx.db
      .query<{ total: number }, []>('SELECT COUNT(*) AS total FROM tasks')
      .get();
    expect(count?.total).toBe(0);
  });

  test('requires auth and reports an unknown media row', async () => {
    const harness = makeHarness();
    const noAuth = await postPreview(harness, { media_id: 'm_x', params: {} }, {});
    expect(noAuth.status).toBe(401);

    const missing = await postPreview(harness, { media_id: 'm_missing', params: {} });
    expect(missing.status).toBe(404);
  });
});

describe('trial --auto', () => {
  function metaOf(harness: Harness, id: string): Record<string, unknown> {
    const row = harness.ctx.db
      .query<{ compile_meta_json: string }, [string]>(
        'SELECT compile_meta_json FROM tasks WHERE id = ?',
      )
      .get(id);
    return JSON.parse(row?.compile_meta_json ?? '{}') as Record<string, unknown>;
  }

  test('auto creates one queued trial per suggest tier', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const response = await postTrial(harness, { media_id: media.id, auto: true });
    expect(response.status).toBe(201);
    const data = trialResponseSchema.parse((await readEnvelope(response)).data);
    expect(data.tasks).toHaveLength(3);
    expect(data.tasks.every((task) => task.status === 'queued')).toBe(true);
    expect(new Set(data.tasks.map((task) => task.id)).size).toBe(3);

    // The tiers share one group and are ordered quality -> balanced -> small.
    const details = [];
    for (const task of data.tasks) {
      details.push(await detailOf(harness, task.id));
    }
    const qualities = details.map((detail) => {
      const params = detail.params as { video: { quality: number | null } } | null;
      return params?.video.quality ?? null;
    });
    expect(qualities).toEqual([18, 23, 28]);
    expect(new Set(details.map((detail) => detail.summary.group_id)).size).toBe(1);
    for (const task of data.tasks) {
      expect(metaOf(harness, task.id).suggest_version).toBe(SUGGEST_VERSION);
    }
  });

  test('auto cannot be combined with params or a preset', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const withParams = await postTrial(harness, { media_id: media.id, auto: true, params: {} });
    expect(withParams.status).toBe(400);
    const envelope = await readEnvelope(withParams);
    expect(envelope.error?.code).toBe('parameter_invalid');

    const withPreset = await postTrial(harness, {
      media_id: media.id,
      auto: true,
      preset: 'web-1080p',
    });
    expect(withPreset.status).toBe(400);
    expect((await readEnvelope(withPreset)).error?.code).toBe('parameter_invalid');
  });

  test('a same-generation auto request dedupes; plain rows never satisfy auto', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const first = trialResponseSchema.parse(
      (await readEnvelope(await postTrial(harness, { media_id: media.id, auto: true }))).data,
    );
    harness.ctx.db.run("UPDATE tasks SET status = 'done' WHERE group_id = ?", [first.group_id]);

    // Same suggestion version and params: every tier is reused.
    const second = trialResponseSchema.parse(
      (await readEnvelope(await postTrial(harness, { media_id: media.id, auto: true }))).data,
    );
    expect(second.tasks.map((task) => task.reused_from)).toEqual(
      first.tasks.map((task) => task.id),
    );
    expect(countTasks(harness)).toBe(3);

    // A plain request may still reuse an auto row with identical params: the
    // auto-version component only participates for auto requests (plan.md M3 #2).
    const balanced = second.tasks[1]!.id;
    const plain = trialResponseSchema.parse(
      (await readEnvelope(await postTrial(harness, { media_id: media.id, params: {} }))).data,
    );
    expect(plain.tasks[0]?.reused_from).toBe(balanced);
    expect(countTasks(harness)).toBe(3);
  });

  test('auto rows ignore plain done rows: the suggest version differs', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    // A plain done trial with default params (quality 23) exists.
    const plain = trialResponseSchema.parse(
      (await readEnvelope(await postTrial(harness, { media_id: media.id, params: {} }))).data,
    );
    harness.ctx.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [plain.tasks[0]!.id]);

    const auto = trialResponseSchema.parse(
      (await readEnvelope(await postTrial(harness, { media_id: media.id, auto: true }))).data,
    );
    // The plain row has no suggest_version, so the balanced tier (quality 23,
    // same params_hash) is not reused — auto queues all three tiers fresh.
    expect(auto.tasks.every((task) => task.reused_from === null)).toBe(true);
    expect(auto.tasks.every((task) => task.status === 'queued')).toBe(true);
    expect(countTasks(harness)).toBe(4);
  });

  test('preview with auto compiles the same three tiers without writing rows', async () => {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    const media = insertTestMedia(harness);

    const response = await postPreview(harness, { media_id: media.id, auto: true });
    expect(response.status).toBe(200);
    const preview = trialPreviewDataSchema.parse((await readEnvelope(response)).data);
    expect(preview.items).toHaveLength(3);
    expect(preview.items.map((item) => item.params.video.quality)).toEqual([18, 23, 28]);

    const count = harness.ctx.db
      .query<{ total: number }, []>('SELECT COUNT(*) AS total FROM tasks')
      .get();
    expect(count?.total).toBe(0);
  });
});
