import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { type RawData, rawDataSchema, type VerifyData, verifyDataSchema } from '@ffbeacon/contract';
import type { ProbeRunResult } from '../src/server/ffprobe-run';
import type { ProcessResult } from '../src/server/process';
import type { RawIo } from '../src/server/service/raw';
import type { VerifyIo } from '../src/server/service/verify';
import {
  bearer,
  cleanupAll,
  insertTestMedia,
  makeHarness,
  readEnvelope,
  sampleFacts,
} from './support';

afterEach(cleanupAll);

const ffmpegInfo = {
  path: 'C:/bin/ffmpeg.exe',
  version: '7.1',
  ffprobe: 'C:/bin/ffprobe.exe',
};

function processResult(overrides: Partial<ProcessResult> = {}): ProcessResult {
  return {
    exitCode: 0,
    stdout: new TextEncoder().encode('ok'),
    stderrTail: '',
    timedOut: false,
    spawnError: null,
    ...overrides,
  };
}

function rawIoSpy() {
  const calls: string[][] = [];
  const logs: Array<{ path: string; text: string }> = [];
  let result = processResult();
  const io: RawIo = {
    run: async (cmd) => {
      calls.push(cmd);
      return result;
    },
    now: () => 1000,
    ensureDir: () => {},
    writeLog: (path, text) => {
      logs.push({ path, text });
    },
  };
  return {
    io,
    calls,
    logs,
    setResult: (next: ProcessResult) => {
      result = next;
    },
  };
}

describe('POST /api/raw', () => {
  test('dry_run returns the argv without spawning or writing a log', async () => {
    const spy = rawIoSpy();
    const { app } = makeHarness({ ffmpeg: ffmpegInfo, deps: { rawIo: spy.io } });

    const response = await app.request('/api/raw', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ argv: ['-version'], dry_run: true }),
    });
    expect(response.status).toBe(200);
    const data = rawDataSchema.parse((await readEnvelope(response)).data) as RawData;
    expect(data).toMatchObject({
      tool: 'ffmpeg',
      argv: ['-version'],
      dry_run: true,
      exit_code: null,
      duration_ms: null,
      log_path: null,
      timed_out: false,
      from_task: null,
    });
    expect(spy.calls).toHaveLength(0);
    expect(spy.logs).toHaveLength(0);
  });

  test('runs the exact argv and keeps a non-zero exit as data, not an error', async () => {
    const spy = rawIoSpy();
    spy.setResult(processResult({ exitCode: 1, stderrTail: 'Unknown encoder' }));
    const { app } = makeHarness({ ffmpeg: ffmpegInfo, deps: { rawIo: spy.io } });

    const response = await app.request('/api/raw', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ argv: ['-i', 'in.mp4', '-x'], timeout: 30 }),
    });
    expect(response.status).toBe(200);
    const envelope = await readEnvelope(response);
    expect(envelope.ok).toBe(true);
    const data = rawDataSchema.parse(envelope.data);
    expect(data.exit_code).toBe(1);
    expect(data.stderr_tail).toBe('Unknown encoder');
    expect(spy.calls).toEqual([['C:/bin/ffmpeg.exe', '-i', 'in.mp4', '-x']]);
    expect(spy.logs).toHaveLength(1);
    expect(spy.logs[0]?.path).toContain(join('logs', 'raw'));
    expect(spy.logs[0]?.text).toContain('exit_code: 1');
  });

  test('from_task rebuilds the stored argv of a task', async () => {
    const spy = rawIoSpy();
    const harness = makeHarness({ ffmpeg: ffmpegInfo, deps: { rawIo: spy.io } });
    harness.ctx.db.run(
      `INSERT INTO tasks (id, seq, kind, status, argv_json, created_at)
       VALUES ('t_raw', 1, 'trial', 'failed', '["-y","-i","a.mp4","out.mp4"]',
               '2026-11-19T00:00:00.000Z')`,
    );

    const response = await harness.app.request('/api/raw', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from_task: 't_raw', dry_run: true }),
    });
    expect(response.status).toBe(200);
    const data = rawDataSchema.parse((await readEnvelope(response)).data);
    expect(data.argv).toEqual(['-y', '-i', 'a.mp4', 'out.mp4']);
    expect(data.from_task).toBe('t_raw');
  });

  test('dry_run needs no configured binary: it is argv only', async () => {
    const { app } = makeHarness();
    const response = await app.request('/api/raw', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ argv: ['-version'], dry_run: true }),
    });
    expect(response.status).toBe(200);
    const data = rawDataSchema.parse((await readEnvelope(response)).data);
    expect(data.exit_code).toBeNull();
    expect(data.log_path).toBeNull();
  });

  test('a binary that cannot start is ffmpeg_missing, not a tool exit', async () => {
    const spy = rawIoSpy();
    spy.setResult(processResult({ exitCode: -1, spawnError: 'ENOENT', stderrTail: '' }));
    const { app } = makeHarness({ ffmpeg: ffmpegInfo, deps: { rawIo: spy.io } });

    const response = await app.request('/api/raw', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ argv: ['-version'] }),
    });
    expect(response.status).toBe(409);
    const error = (await readEnvelope(response)).error;
    expect(error?.code).toBe('ffmpeg_missing');
  });

  test('rejects the browser session: raw is Bearer-only', async () => {
    const { app } = makeHarness({ ffmpeg: ffmpegInfo });
    const response = await app.request('/api/raw', {
      method: 'POST',
      headers: { Cookie: 'ffbeacon_session=test-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ argv: ['-version'] }),
    });
    expect(response.status).toBe(401);
    expect((await readEnvelope(response)).error?.code).toBe('unauthorized');
  });

  test('rejects a body with both argv and from_task', async () => {
    const { app } = makeHarness({ ffmpeg: ffmpegInfo });
    const response = await app.request('/api/raw', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ argv: ['-version'], from_task: 't_1' }),
    });
    expect(response.status).toBe(400);
    expect((await readEnvelope(response)).error?.code).toBe('parameter_invalid');
  });
});

function probeResult(overrides: Record<string, unknown> = {}): ProbeRunResult {
  return {
    ok: true,
    exitCode: 0,
    timedOut: false,
    stderrTail: '',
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
          display_aspect_ratio: '16:9',
          r_frame_rate: '30/1',
          avg_frame_rate: '30/1',
          ...overrides,
        },
      ],
      format: {
        format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
        duration: '2.0',
        size: '250000',
        bit_rate: '1000000',
      },
    },
  };
}

function verifyIo(options: {
  probe?: ProbeRunResult;
  moov?: boolean | null;
  size?: number;
  statFile?: VerifyIo['statFile'];
}): VerifyIo {
  return {
    statFile: options.statFile ?? (() => ({ size: options.size ?? 100_000, isFile: true })),
    runProbe: async () => options.probe ?? probeResult(),
    moovBeforeMdat: () => (options.moov === undefined ? true : options.moov),
  };
}

function insertDoneTask(
  harness: ReturnType<typeof makeHarness>,
  params: unknown,
  overrides: { status?: string; outputPath?: string; outputBytes?: number } = {},
): string {
  const media = insertTestMedia(harness);
  const id = `t_done_${Math.random().toString(36).slice(2, 8)}`;
  harness.ctx.db.run(
    `INSERT INTO tasks (id, seq, kind, status, media_id, output_path, params_json, argv_json,
                        created_at, finished_at, output_bytes)
     VALUES (?, 1, 'trial', ?, ?, ?, ?, '["-hide_banner"]',
             '2026-11-19T00:00:00.000Z', '2026-11-19T00:01:00.000Z', ?)`,
    [
      id,
      overrides.status ?? 'done',
      media.id,
      overrides.outputPath ?? join(harness.root, 'out.mp4'),
      JSON.stringify(params),
      overrides.outputBytes ?? 100000,
    ],
  );
  return id;
}

describe('GET /api/tasks/:id/verify', () => {
  test('passes when the output matches the compiled plan and source facts', async () => {
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({}) },
    });
    const id = insertDoneTask(harness, {
      video: { codec: 'h264', pixel_format: 'yuv420p' },
      container: 'mp4',
      faststart: true,
    });

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    expect(response.status).toBe(200);
    const data = verifyDataSchema.parse((await readEnvelope(response)).data) as VerifyData;
    expect(data.passed).toBe(true);
    expect(data.file_bytes).toBe(100_000);
    expect(data.source_bytes).toBe(sampleFacts.size);
    const byName = Object.fromEntries(data.checks.map((check) => [check.name, check]));
    expect(byName.encoder).toMatchObject({ severity: 'pass', expected: 'h264', actual: 'h264' });
    expect(byName.container?.severity).toBe('pass');
    expect(byName.faststart?.severity).toBe('pass');
    expect(byName.duration?.severity).toBe('pass');
    expect(byName.bytes).toMatchObject({
      severity: 'pass',
      expected: '100000 B',
      actual: '100000 B',
    });
    expect(byName.size_ratio?.severity).toBe('pass');
  });

  test('a truncated or replaced output fails the recorded-bytes check', async () => {
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({ size: 1 }) },
    });
    const id = insertDoneTask(harness, {
      video: { codec: 'h264', pixel_format: 'yuv420p' },
      container: 'mp4',
    });

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    const data = verifyDataSchema.parse((await readEnvelope(response)).data);
    expect(data.checks.find((check) => check.name === 'bytes')).toMatchObject({
      severity: 'fail',
      expected: '100000 B',
      actual: '1 B',
    });
    expect(data.passed).toBe(false);
  });

  test('reports each mismatch and does not pass', async () => {
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({ moov: false }) },
    });
    const id = insertDoneTask(harness, {
      video: { codec: 'hevc', pixel_format: 'yuv420p10le' },
      container: 'mkv',
    });

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    expect(response.status).toBe(200);
    const data = verifyDataSchema.parse((await readEnvelope(response)).data);
    expect(data.passed).toBe(false);
    const byName = Object.fromEntries(data.checks.map((check) => [check.name, check]));
    expect(byName.encoder?.severity).toBe('fail');
    expect(byName.pixel_format?.severity).toBe('fail');
    expect(byName.container?.severity).toBe('fail');
    expect(byName.duration?.severity).toBe('pass');
  });

  test('faststart is checked only for an mp4 plan that asked for it', async () => {
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({ moov: null }) },
    });
    const id = insertDoneTask(harness, {
      video: { codec: 'h264' },
      container: 'mp4',
      faststart: true,
    });

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    const data = verifyDataSchema.parse((await readEnvelope(response)).data);
    const faststart = data.checks.find((check) => check.name === 'faststart');
    expect(faststart).toMatchObject({ severity: 'not_applicable' });
    // An indeterminate check never fails the run, and the true ones still pass it.
    expect(data.passed).toBe(true);
  });

  test('webm is not mistaken for mkv (ffprobe reports matroska,webm)', async () => {
    const probe = probeResult();
    (probe.json as { format: { format_name: string } }).format.format_name = 'matroska,webm';
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({ probe }) },
    });
    const id = insertDoneTask(
      harness,
      { video: { codec: 'h264' }, container: 'webm' },
      { outputPath: join(harness.root, 'out.webm') },
    );

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    const data = verifyDataSchema.parse((await readEnvelope(response)).data);
    const container = data.checks.find((check) => check.name === 'container');
    expect(container).toMatchObject({ severity: 'pass', expected: 'webm', actual: 'webm' });
    expect(data.passed).toBe(true);
  });

  test('mkv stays mkv: the shared matroska,webm name is not enough', async () => {
    const probe = probeResult();
    (probe.json as { format: { format_name: string } }).format.format_name = 'matroska,webm';
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({ probe }) },
    });
    const id = insertDoneTask(
      harness,
      { video: { codec: 'h264' }, container: 'mkv' },
      { outputPath: join(harness.root, 'out.mkv') },
    );

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    const data = verifyDataSchema.parse((await readEnvelope(response)).data);
    const container = data.checks.find((check) => check.name === 'container');
    expect(container).toMatchObject({ severity: 'pass', expected: 'mkv', actual: 'mkv' });
    expect(data.passed).toBe(true);
  });

  test('a webm plan pointed at an .mkv output does not pass', async () => {
    const probe = probeResult();
    (probe.json as { format: { format_name: string } }).format.format_name = 'matroska,webm';
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({ probe }) },
    });
    const id = insertDoneTask(
      harness,
      { video: { codec: 'h264' }, container: 'webm' },
      { outputPath: join(harness.root, 'out.mkv') },
    );

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    const data = verifyDataSchema.parse((await readEnvelope(response)).data);
    expect(data.checks.find((check) => check.name === 'container')?.severity).toBe('fail');
    expect(data.passed).toBe(false);
  });

  test('a size target beyond ±5% is a warn, not a fail', async () => {
    // 100000 B against a 1 MB target misses by far more than 5%.
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({ size: 100_000 }) },
    });
    const id = insertDoneTask(harness, {
      video: { codec: 'h264' },
      container: 'mp4',
      target_size_mb: 1,
    });

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    const data = verifyDataSchema.parse((await readEnvelope(response)).data);
    expect(data.checks.find((check) => check.name === 'target_size')).toMatchObject({
      severity: 'warn',
      expected: '1 MB (±5%)',
    });
    // A missed goal never breaks the run; the exact checks still pass it.
    expect(data.passed).toBe(true);
  });

  test('an output larger than its source is a size_ratio warn', async () => {
    // Stats and the recorded bytes agree, so only the ratio itself warns.
    const grown = (sampleFacts.size ?? 0) + 1;
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({ size: grown }) },
    });
    const id = insertDoneTask(
      harness,
      { video: { codec: 'h264' }, container: 'mp4' },
      { outputBytes: grown },
    );

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    const data = verifyDataSchema.parse((await readEnvelope(response)).data);
    expect(data.checks.find((check) => check.name === 'size_ratio')).toMatchObject({
      severity: 'warn',
    });
    expect(data.passed).toBe(true);
  });

  test('only a done task can be verified', async () => {
    const harness = makeHarness({ ffmpeg: ffmpegInfo, deps: { verifyIo: verifyIo({}) } });
    const id = insertDoneTask(harness, { video: { codec: 'h264' } }, { status: 'running' });

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    expect(response.status).toBe(409);
    expect((await readEnvelope(response)).error).toMatchObject({
      code: 'state_conflict',
      details: { reason: 'not_done', status: 'running' },
    });
  });

  test('a missing output file is not_found, not a passing check', async () => {
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: { verifyIo: verifyIo({ statFile: () => null }) },
    });
    const id = insertDoneTask(harness, { video: { codec: 'h264' } });

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    expect(response.status).toBe(404);
    expect((await readEnvelope(response)).error).toMatchObject({
      code: 'not_found',
      details: { reason: 'output_missing' },
    });
  });

  test('an unreadable output is input_unreadable with the probe reason', async () => {
    const harness = makeHarness({
      ffmpeg: ffmpegInfo,
      deps: {
        verifyIo: verifyIo({
          probe: { ok: false, exitCode: 1, json: null, stderrTail: 'bad', timedOut: false },
        }),
      },
    });
    const id = insertDoneTask(harness, { video: { codec: 'h264' } });

    const response = await harness.app.request(`/api/tasks/${id}/verify`, { headers: bearer });
    expect(response.status).toBe(400);
    expect((await readEnvelope(response)).error).toMatchObject({
      code: 'input_unreadable',
      details: { reason: 'probe_failed', exit_code: 1 },
    });
  });
});
