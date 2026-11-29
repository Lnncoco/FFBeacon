import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  type FsData,
  fsDataSchema,
  probeDataSchema,
  taskDetailSchema,
  taskListDataSchema,
} from '@ffbeacon/contract';
import type { FsIo } from '../src/server/service/fs';
import type { ProbeIo } from '../src/server/service/probe';
import type { ThumbnailRunInput } from '../src/server/service/thumbnail';
import { bearer, cleanupAll, makeHarness, readEnvelope, sampleFacts } from './support';

afterEach(cleanupAll);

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

function probeIoFor(): ProbeIo {
  return {
    statFile(filePath) {
      try {
        const stats = statSync(filePath);
        return {
          size: stats.size,
          mtimeMs: Math.round(stats.mtimeMs),
          isFile: stats.isFile(),
          realPath: filePath,
        };
      } catch {
        return null;
      }
    },
    hashFile: async () => `v2:${'a'.repeat(64)}`,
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

function fsIoFor(home: string, files: string[], dirs: string[]): FsIo {
  return {
    platform: 'win32',
    home,
    stat(path) {
      if (path === home) {
        return { isDirectory: true, size: 0, mtimeMs: 1 };
      }
      if (files.includes(path)) {
        return { isDirectory: false, size: 3, mtimeMs: 1 };
      }
      if (dirs.includes(path)) {
        return { isDirectory: true, size: 0, mtimeMs: 1 };
      }
      return null;
    },
    list(path) {
      if (path !== home) {
        return null;
      }
      return ['b.mp4', 'a.mkv', 'notes.txt', 'sub'];
    },
    exists: (path) => path === 'C:\\',
  };
}

interface ThumbCall extends ThumbnailRunInput {
  atMs: number;
}

describe('POST /api/probe', () => {
  test('requires auth and validates the body', async () => {
    const { app } = makeHarness({ deps: { probeIo: probeIoFor() } });

    const denied = await app.request('/api/probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'C:/v/a.mp4' }),
    });
    expect(denied.status).toBe(401);

    const missing = await app.request('/api/probe', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(missing.status).toBe(400);
    const body = await readEnvelope(missing);
    expect(body.ok).toBe(false);
    expect(body.error?.code).toBe('parameter_invalid');

    const badJson = await app.request('/api/probe', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: '{oops',
    });
    expect(badJson.status).toBe(400);
    expect((await readEnvelope(badJson)).error?.code).toBe('parameter_invalid');
  });

  test('returns ProbeData with facts and reuses the cache', async () => {
    const { app, root } = makeHarness({
      ffmpeg: { path: 'ffmpeg.exe', version: '9.0', ffprobe: 'ffprobe.exe' },
      deps: { probeIo: probeIoFor() },
    });
    const source = join(root, 'a.mp4');
    writeFileSync(source, 'not really a video');

    const first = await app.request('/api/probe', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: source }),
    });
    expect(first.status).toBe(200);
    const firstBody = await readEnvelope(first);
    expect(firstBody.ok).toBe(true);
    const data = probeDataSchema.parse(firstBody.data);
    expect(data.cached).toBe(false);
    expect(data.facts.width).toBe(1920);

    const second = await app.request('/api/probe', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: source }),
    });
    const secondData = probeDataSchema.parse((await readEnvelope(second)).data);
    expect(secondData.cached).toBe(true);
    expect(secondData.media_id).toBe(data.media_id);
  });

  test('a relative path is rejected instead of resolving against the server cwd', async () => {
    const { app } = makeHarness({ deps: { probeIo: probeIoFor() } });
    const response = await app.request('/api/probe', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'a.mp4' }),
    });
    expect(response.status).toBe(400);
    const body = await readEnvelope(response);
    expect(body.error?.code).toBe('parameter_invalid');
    expect(body.error?.details).toEqual({
      fields: [{ field: 'path', reason: 'not_absolute' }],
    });
  });

  test('a missing ffprobe is ffmpeg_missing (409) and a missing file is input_unreadable', async () => {
    const { app, root } = makeHarness({ deps: { probeIo: probeIoFor() } });
    const source = join(root, 'a.mp4');
    writeFileSync(source, 'x');

    const noProbe = await app.request('/api/probe', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: source }),
    });
    expect(noProbe.status).toBe(409);
    expect((await readEnvelope(noProbe)).error?.code).toBe('ffmpeg_missing');

    const withProbe = makeHarness({
      ffmpeg: { path: 'ffmpeg.exe', version: '9.0', ffprobe: 'ffprobe.exe' },
      deps: { probeIo: probeIoFor() },
    });
    const missing = await withProbe.app.request('/api/probe', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: join(withProbe.root, 'nope.mp4') }),
    });
    expect(missing.status).toBe(400);
    expect((await readEnvelope(missing)).error?.code).toBe('input_unreadable');
  });
});

describe('GET /api/tasks and /api/tasks/:id', () => {
  test('an empty database returns an empty page', async () => {
    const { app } = makeHarness();
    const response = await app.request('/api/tasks', { headers: bearer });
    expect(response.status).toBe(200);
    expect(taskListDataSchema.parse((await readEnvelope(response)).data)).toEqual({
      next_seq: 0,
      has_more: false,
      tasks: [],
    });
  });

  test('accepts the UI session cookie as auth', async () => {
    const { app } = makeHarness();
    const response = await app.request('/api/tasks', {
      headers: { Cookie: 'ffbeacon_session=test-token' },
    });
    expect(response.status).toBe(200);
  });

  test('filters and shows one task, and 404s an unknown id', async () => {
    const harness = makeHarness();
    harness.ctx.db.run(
      `INSERT INTO tasks (id, seq, kind, status, group_id, created_at, source_path_snapshot)
       VALUES ('t_1', 1, 'trial', 'draft', 'g_1', '2026-11-19T00:00:00.000Z', 'C:/v/a.mp4')`,
    );

    const filtered = await harness.app.request('/api/tasks?kind=trial&limit=10', {
      headers: bearer,
    });
    const page = taskListDataSchema.parse((await readEnvelope(filtered)).data);
    expect(page.tasks.map((task) => task.id)).toEqual(['t_1']);
    expect(page.tasks[0]?.next_action).toBe('confirm');

    const detail = await harness.app.request('/api/tasks/t_1', { headers: bearer });
    expect(detail.status).toBe(200);
    expect(taskDetailSchema.parse((await readEnvelope(detail)).data).summary.id).toBe('t_1');

    const missing = await harness.app.request('/api/tasks/t_nope', { headers: bearer });
    expect(missing.status).toBe(404);
    expect((await readEnvelope(missing)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'task_not_found' },
    });
  });

  test('invalid filters are parameter_invalid with field details', async () => {
    const { app } = makeHarness();
    const response = await app.request('/api/tasks?kind=preview&since=x', { headers: bearer });
    expect(response.status).toBe(400);
    const error = (await readEnvelope(response)).error;
    expect(error?.code).toBe('parameter_invalid');
    expect(error?.details).toMatchObject({
      fields: [{ field: 'kind' }, { field: 'since' }],
    });
  });
});

describe('GET /api/fs', () => {
  test('lists the videos of the configured home and requires auth', async () => {
    const home = 'C:\\Users\\tester';
    const { app } = makeHarness({
      homeDir: home,
      deps: { fsIo: fsIoFor(home, [`${home}\\a.mkv`, `${home}\\b.mp4`], [`${home}\\sub`]) },
    });

    expect((await app.request('/api/fs')).status).toBe(401);

    const response = await app.request('/api/fs?path=C%3A%5CUsers%5Ctester&mode=files', {
      headers: bearer,
    });
    expect(response.status).toBe(200);
    const data: FsData = fsDataSchema.parse((await readEnvelope(response)).data);
    expect(data.path).toBe(home);
    expect(data.entries.map((entry) => entry.name)).toEqual(['sub', 'a.mkv', 'b.mp4']);
    expect(data.roots).toEqual([{ name: 'C:', path: 'C:\\' }]);
  });

  test('mode and path errors keep the documented codes', async () => {
    const home = 'C:\\Users\\tester';
    const { app } = makeHarness({ deps: { fsIo: fsIoFor(home, [], []) } });

    const badMode = await app.request('/api/fs?mode=all', { headers: bearer });
    expect(badMode.status).toBe(400);
    expect((await readEnvelope(badMode)).error?.code).toBe('parameter_invalid');

    const badPath = await app.request('/api/fs?path=C%3A%5Cnope', { headers: bearer });
    expect(badPath.status).toBe(400);
    expect((await readEnvelope(badPath)).error?.code).toBe('fs_path_invalid');
  });
});

describe('GET/HEAD /api/media/:id/file', () => {
  function mediaHarness(): {
    app: ReturnType<typeof makeHarness>['app'];
    root: string;
    id: string;
  } {
    const harness = makeHarness();
    const source = join(harness.root, 'source.mp4');
    writeFileSync(source, '0123456789');
    const media = {
      id: 'm_1',
      path: source,
      real_path: source,
      size: 10,
      mtime_ms: 1,
      fingerprint_sha256: 'f',
      facts: sampleFacts,
      probed_at: '2026-11-19T00:00:00.000Z',
      created_at: '2026-11-19T00:00:00.000Z',
    };
    harness.ctx.db.run(
      `INSERT INTO media (id, seq, path, real_path, size, mtime_ms, fingerprint_sha256, facts_json, probed_at, created_at)
       VALUES (?, 1, ?, ?, 10, 1, 'f', ?, '2026-11-19T00:00:00.000Z', '2026-11-19T00:00:00.000Z')`,
      [media.id, media.path, media.real_path, JSON.stringify(media.facts)],
    );
    return { app: harness.app, root: harness.root, id: media.id };
  }

  test('serves the whole file only through the media row', async () => {
    const { app, id } = mediaHarness();
    expect((await app.request(`/api/media/${id}/file`)).status).toBe(401);

    const response = await app.request(`/api/media/${id}/file`, { headers: bearer });
    expect(response.status).toBe(200);
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(response.headers.get('content-length')).toBe('10');
    expect(await response.text()).toBe('0123456789');
  });

  test('answers 206 with Content-Range for bounded, open and suffix ranges', async () => {
    const { app, id } = mediaHarness();

    const bounded = await app.request(`/api/media/${id}/file`, {
      headers: { ...bearer, Range: 'bytes=2-4' },
    });
    expect(bounded.status).toBe(206);
    expect(bounded.headers.get('content-range')).toBe('bytes 2-4/10');
    expect(bounded.headers.get('content-length')).toBe('3');
    expect(await bounded.text()).toBe('234');

    const open = await app.request(`/api/media/${id}/file`, {
      headers: { ...bearer, Range: 'bytes=7-' },
    });
    expect(open.status).toBe(206);
    expect(await open.text()).toBe('789');

    const suffix = await app.request(`/api/media/${id}/file`, {
      headers: { ...bearer, Range: 'bytes=-3' },
    });
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('content-range')).toBe('bytes 7-9/10');
    expect(await suffix.text()).toBe('789');
  });

  test('416 carries `bytes */size`; malformed ranges fall back to 200', async () => {
    const { app, id } = mediaHarness();

    const unsatisfiable = await app.request(`/api/media/${id}/file`, {
      headers: { ...bearer, Range: 'bytes=50-60' },
    });
    expect(unsatisfiable.status).toBe(416);
    expect(unsatisfiable.headers.get('content-range')).toBe('bytes */10');
    expect(unsatisfiable.headers.get('content-length')).toBe('0');

    const malformed = await app.request(`/api/media/${id}/file`, {
      headers: { ...bearer, Range: 'items=0-1' },
    });
    expect(malformed.status).toBe(200);
    expect(await malformed.text()).toBe('0123456789');
  });

  test('HEAD returns headers without a body', async () => {
    const { app, id } = mediaHarness();
    const response = await app.request(`/api/media/${id}/file`, {
      method: 'HEAD',
      headers: bearer,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe('10');
    expect(await response.text()).toBe('');
  });

  test('unknown media and missing files are not_found', async () => {
    const { app, root, id } = mediaHarness();
    const missingMedia = await app.request('/api/media/m_nope/file', { headers: bearer });
    expect(missingMedia.status).toBe(404);
    expect((await readEnvelope(missingMedia)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'media_not_found' },
    });

    const { rmSync } = await import('node:fs');
    rmSync(join(root, 'source.mp4'));
    const missingFile = await app.request(`/api/media/${id}/file`, { headers: bearer });
    expect(missingFile.status).toBe(404);
    expect((await readEnvelope(missingFile)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'media_file_missing' },
    });
  });
});

describe('GET/HEAD /api/tasks/:id/file', () => {
  function taskFileHarness(content: string | null): {
    app: ReturnType<typeof makeHarness>['app'];
    root: string;
  } {
    const harness = makeHarness();
    const output = join(harness.root, 'tmp', 'trials', 't_out.mp4');
    if (content !== null) {
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, content);
    }
    harness.ctx.db.run(
      `INSERT INTO tasks (id, seq, kind, status, output_path, created_at)
       VALUES ('t_out', 1, 'trial', 'done', ?, '2026-11-19T00:00:00.000Z')`,
      [output],
    );
    return { app: harness.app, root: harness.root };
  }

  test('serves that row output, requires auth and answers Range with 206', async () => {
    const { app } = taskFileHarness('0123456789');
    expect((await app.request('/api/tasks/t_out/file')).status).toBe(401);

    const whole = await app.request('/api/tasks/t_out/file', { headers: bearer });
    expect(whole.status).toBe(200);
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(whole.headers.get('content-type')).toBe('video/mp4');
    expect(whole.headers.get('content-length')).toBe('10');
    expect(await whole.text()).toBe('0123456789');

    const ranged = await app.request('/api/tasks/t_out/file', {
      headers: { ...bearer, Range: 'bytes=2-4' },
    });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get('content-range')).toBe('bytes 2-4/10');
    expect(await ranged.text()).toBe('234');

    const head = await app.request('/api/tasks/t_out/file', {
      method: 'HEAD',
      headers: bearer,
    });
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('10');
    expect(await head.text()).toBe('');
  });

  test('an unknown task and a cleaned output are plain 404s', async () => {
    const { app, root } = taskFileHarness('0123456789');
    const missingTask = await app.request('/api/tasks/t_nope/file', { headers: bearer });
    expect(missingTask.status).toBe(404);
    expect((await readEnvelope(missingTask)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'task_not_found' },
    });

    rmSync(join(root, 'tmp', 'trials', 't_out.mp4'));
    const cleaned = await app.request('/api/tasks/t_out/file', { headers: bearer });
    expect(cleaned.status).toBe(404);
    expect((await readEnvelope(cleaned)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'output_missing' },
    });
  });

  test('a task row without an output path is 404 as well', async () => {
    const harness = makeHarness();
    harness.ctx.db.run(
      `INSERT INTO tasks (id, seq, kind, status, created_at)
       VALUES ('t_nofile', 1, 'trial', 'failed', '2026-11-19T00:00:00.000Z')`,
    );
    const response = await harness.app.request('/api/tasks/t_nofile/file', { headers: bearer });
    expect(response.status).toBe(404);
    expect((await readEnvelope(response)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'output_missing' },
    });
  });
});

describe('GET /api/tasks/:id/thumbnail', () => {
  function taskThumbHarness(content: string | null = 'OUTPUT-BYTES'): {
    app: ReturnType<typeof makeHarness>['app'];
    calls: ThumbCall[];
    root: string;
    output: string;
  } {
    const calls: ThumbCall[] = [];
    const harness = makeHarness({
      ffmpeg: { path: 'ffmpeg.exe', version: '9.0', ffprobe: 'ffprobe.exe' },
      deps: {
        thumbnailRun: async (input) => {
          calls.push({ ...input });
          writeFileSync(input.outputPath, 'JPEGDATA');
          return { ok: true, exitCode: 0, timedOut: false };
        },
      },
    });
    const output = join(harness.root, 'tmp', 'trials', 't_out.mp4');
    if (content !== null) {
      mkdirSync(dirname(output), { recursive: true });
      writeFileSync(output, content);
    }
    harness.ctx.db.run(
      `INSERT INTO media (id, seq, path, real_path, size, mtime_ms, fingerprint_sha256, facts_json, probed_at, created_at)
       VALUES ('m_1', 1, ?, ?, 10, 1, 'fp', ?, '2026-11-19T00:00:00.000Z', '2026-11-19T00:00:00.000Z')`,
      [output, output, JSON.stringify({ ...sampleFacts, duration_ms: 2000 })],
    );
    harness.ctx.db.run(
      `INSERT INTO tasks (id, seq, kind, status, media_id, output_path, created_at)
       VALUES ('t_out', 2, 'trial', 'done', 'm_1', ?, '2026-11-19T00:00:00.000Z')`,
      [output],
    );
    return { app: harness.app, calls, root: harness.root, output };
  }

  test('extracts one frame of the output and caches it on the second call', async () => {
    const { app, calls } = taskThumbHarness();
    expect((await app.request('/api/tasks/t_out/thumbnail')).status).toBe(401);

    const first = await app.request('/api/tasks/t_out/thumbnail', { headers: bearer });
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('image/jpeg');
    expect(await first.text()).toBe('JPEGDATA');
    expect(calls).toHaveLength(1);
    // Duration comes from the task's media row, so the default is 10% of 2 s.
    expect(calls[0]?.atMs).toBe(200);

    const second = await app.request('/api/tasks/t_out/thumbnail', { headers: bearer });
    expect(second.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  test('a re-created output file does not serve the stale cached frame', async () => {
    const { app, calls, output } = taskThumbHarness();
    expect((await app.request('/api/tasks/t_out/thumbnail', { headers: bearer })).status).toBe(200);
    expect(calls).toHaveLength(1);

    // Same path, different size: the cache key covers size and mtime.
    writeFileSync(output, 'A-DIFFERENT-LENGTH');
    expect((await app.request('/api/tasks/t_out/thumbnail', { headers: bearer })).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  test('unknown task and cleaned output are not_found, with no extraction', async () => {
    const { app, calls, output } = taskThumbHarness();
    const missingTask = await app.request('/api/tasks/t_nope/thumbnail', { headers: bearer });
    expect(missingTask.status).toBe(404);
    expect((await readEnvelope(missingTask)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'task_not_found' },
    });

    rmSync(output);
    const cleaned = await app.request('/api/tasks/t_out/thumbnail', { headers: bearer });
    expect(cleaned.status).toBe(404);
    expect((await readEnvelope(cleaned)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'output_missing' },
    });
    expect(calls).toHaveLength(0);
  });
});

describe('GET /api/media/:id/thumbnail', () => {
  function thumbHarness(
    options: {
      ffmpeg?: string | null;
      runner?: (
        input: ThumbnailRunInput,
      ) => Promise<{ ok: boolean; exitCode: number; timedOut: boolean }>;
    } = {},
  ): {
    app: ReturnType<typeof makeHarness>['app'];
    calls: ThumbCall[];
    id: string;
    root: string;
  } {
    const calls: ThumbCall[] = [];
    const harness = makeHarness({
      ffmpeg: {
        path: options.ffmpeg === undefined ? 'ffmpeg.exe' : options.ffmpeg,
        version: '9.0',
        ffprobe: 'ffprobe.exe',
      },
      deps: {
        thumbnailRun: async (input) => {
          calls.push({ ...input });
          if (options.runner) {
            return options.runner(input);
          }
          writeFileSync(input.outputPath, 'JPEGDATA');
          return { ok: true, exitCode: 0, timedOut: false };
        },
      },
    });
    const source = join(harness.root, 'source.mp4');
    writeFileSync(source, 'video-bytes');
    harness.ctx.db.run(
      `INSERT INTO media (id, seq, path, real_path, size, mtime_ms, fingerprint_sha256, facts_json, probed_at, created_at)
       VALUES ('m_1', 1, ?, ?, 10, 1, 'fp', ?, '2026-11-19T00:00:00.000Z', '2026-11-19T00:00:00.000Z')`,
      [source, source, JSON.stringify({ ...sampleFacts, duration_ms: 2000 })],
    );
    return { app: harness.app, calls, id: 'm_1', root: harness.root };
  }

  test('extracts one frame at 10% by default and caches it', async () => {
    const { app, calls, id } = thumbHarness();
    expect((await app.request(`/api/media/${id}/thumbnail`)).status).toBe(401);

    const first = await app.request(`/api/media/${id}/thumbnail`, { headers: bearer });
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('image/jpeg');
    expect(first.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(await first.text()).toBe('JPEGDATA');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.atMs).toBe(200);

    const second = await app.request(`/api/media/${id}/thumbnail`, { headers: bearer });
    expect(second.status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  test('clamps an explicit at_ms inside the duration', async () => {
    const { app, calls, id } = thumbHarness();
    const response = await app.request(`/api/media/${id}/thumbnail?at_ms=999999`, {
      headers: bearer,
    });
    expect(response.status).toBe(200);
    expect(calls[0]?.atMs).toBe(1999);
  });

  test('at_ms must be a non-negative integer', async () => {
    const { app, id } = thumbHarness();
    const response = await app.request(`/api/media/${id}/thumbnail?at_ms=abc`, {
      headers: bearer,
    });
    expect(response.status).toBe(400);
    expect((await readEnvelope(response)).error?.code).toBe('parameter_invalid');
  });

  test('a failed extraction is thumbnail_failed and leaves no cache file', async () => {
    const { app, id, root } = thumbHarness({
      runner: async () => ({ ok: false, exitCode: 1, timedOut: false }),
    });
    const response = await app.request(`/api/media/${id}/thumbnail`, { headers: bearer });
    expect(response.status).toBe(500);
    expect((await readEnvelope(response)).error).toMatchObject({ code: 'thumbnail_failed' });

    const { readdirSync } = await import('node:fs');
    const thumbs = join(root, 'tmp', 'thumbs');
    expect(readdirSync(thumbs)).toEqual([]);
  });

  test('a missing ffmpeg is ffmpeg_missing (409)', async () => {
    const { app, id } = thumbHarness({ ffmpeg: null });
    const response = await app.request(`/api/media/${id}/thumbnail`, { headers: bearer });
    expect(response.status).toBe(409);
    expect((await readEnvelope(response)).error?.code).toBe('ffmpeg_missing');
  });

  test('only probed media can be previewed', async () => {
    const { app } = thumbHarness();
    const response = await app.request('/api/media/m_nope/thumbnail', { headers: bearer });
    expect(response.status).toBe(404);
    expect((await readEnvelope(response)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'media_not_found' },
    });
  });
});
