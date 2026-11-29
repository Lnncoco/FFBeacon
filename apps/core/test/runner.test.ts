import type { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_CONFIG,
  expandParams,
  type MediaFacts,
  taskMetricsSchema,
} from '@ffbeacon/contract';
import { compileTrial } from '@ffbeacon/ffmpeg';
import { openDatabase, withWriteTx } from '../src/server/db';
import { partialOutputPath } from '../src/server/paths';
import { insertMedia } from '../src/server/repo/media';
import {
  confirmDraftTask,
  getTaskById,
  insertRenderTask,
  insertTrialTask,
  type RenderTaskInsert,
  type TrialTaskInsert,
  toTaskSummary,
} from '../src/server/repo/tasks';
import { classifyFfmpegFailure, createTaskRunner, type TaskRunner } from '../src/server/runner';
import { cancelTasks } from '../src/server/service/cancel';
import { recoverInterruptedTasks } from '../src/server/service/recovery';
import { createEventBus, type EventBus } from '../src/server/sse';
import { cleanupAll, sampleFacts, tempDir } from './support';

const ffmpegPath = Bun.which('ffmpeg');
const hasEncoder = ffmpegPath !== null;

let db: Database | null = null;
let runner: TaskRunner | null = null;

beforeEach(() => {
  db = null;
  runner = null;
});

afterEach(async () => {
  if (runner) {
    await runner.stop();
  }
  db?.close();
  runner = null;
  db = null;
  cleanupAll();
});

function setup(root: string) {
  const database = openDatabase(join(root, 'ffbeacon.db'));
  db = database;
  return database;
}

/** Creates the probed source plus its media row so the media check passes. */
function insertSourceMedia(database: Database, root: string): void {
  const path = join(root, 'source.mp4');
  writeFileSync(path, 'source-bytes');
  const stats = statSync(path);
  insertMedia(database, 1, {
    id: 'm_test',
    kind: 'source',
    path,
    real_path: path,
    size: stats.size,
    mtime_ms: Math.round(stats.mtimeMs),
    fingerprint_sha256: 'f'.repeat(64),
    facts: sampleFacts,
    probed_at: '2026-11-19T00:00:00.000Z',
    created_at: '2026-11-19T00:00:00.000Z',
  });
}

/** A real 320x240/10 fps source whose media row matches the file on disk. */
function insertEncodedSourceMedia(database: Database, root: string): MediaFacts {
  const path = join(root, 'source.mp4');
  const generated = Bun.spawnSync({
    cmd: [
      ffmpegPath as string,
      '-hide_banner',
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x240:rate=10:duration=1',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-an',
      '-f',
      'mp4',
      path,
    ],
    stdout: 'ignore',
    stderr: 'ignore',
  });
  if (generated.exitCode !== 0) {
    throw new Error('fixture source could not be encoded');
  }
  const stats = statSync(path);
  const facts: MediaFacts = {
    ...sampleFacts,
    duration_ms: 1000,
    width: 320,
    height: 240,
    display_width: 320,
    display_height: 240,
    fps: 10,
    avg_fps: 10,
    audio: [],
    bitrate: 200_000,
    size: stats.size,
  };
  insertMedia(database, 1, {
    id: 'm_test',
    kind: 'source',
    path,
    real_path: path,
    size: stats.size,
    mtime_ms: Math.round(stats.mtimeMs),
    fingerprint_sha256: 'f'.repeat(64),
    facts,
    probed_at: '2026-11-23T00:00:00.000Z',
    created_at: '2026-11-23T00:00:00.000Z',
  });
  return facts;
}

function insertRow(
  database: Database,
  root: string,
  value: {
    id: string;
    argv: string[];
    outputName: string;
    durationMs?: number;
    status?: 'queued' | 'running';
  },
): void {
  const outputPath = join(root, 'tmp', 'trials', value.outputName);
  const logPath = join(root, 'logs', `${value.id}.log`);
  mkdirSync(join(root, 'tmp', 'trials'), { recursive: true });
  mkdirSync(join(root, 'logs'), { recursive: true });
  const row: TrialTaskInsert = {
    id: value.id,
    group_id: 'g_test',
    media_id: 'm_test',
    preset_id: null,
    preset_name: null,
    source_path_snapshot: join(root, 'source.mp4'),
    output_path: outputPath,
    params_json: '{}',
    params_hash: 'a'.repeat(64),
    params_contract: 1,
    compile_meta_json: JSON.stringify({ duration_ms: value.durationMs ?? 1000 }),
    argv_json: JSON.stringify(value.argv),
    warnings_json: '[]',
    log_path: logPath,
    created_by: 'cli',
    created_at: new Date().toISOString(),
  };
  withWriteTx(database, (seq) => {
    insertTrialTask(database, seq, row);
  });
}

/** A render row starts as `draft`; `confirmRender` is the only way to queue it. */
function insertRenderRow(
  database: Database,
  root: string,
  value: {
    id: string;
    argv: string[];
    outputName: string;
    durationMs?: number;
    confirm: boolean;
  },
): RenderTaskInsert {
  const outputPath = join(root, 'out', value.outputName);
  const logPath = join(root, 'logs', `${value.id}.log`);
  mkdirSync(join(root, 'out'), { recursive: true });
  mkdirSync(join(root, 'logs'), { recursive: true });
  const row: RenderTaskInsert = {
    id: value.id,
    group_id: 'g_test',
    media_id: 'm_test',
    source_path_snapshot: join(root, 'source.mp4'),
    output_path: outputPath,
    overwrite: false,
    params_json: '{}',
    params_hash: 'b'.repeat(64),
    params_contract: 1,
    compile_meta_json: JSON.stringify({ duration_ms: value.durationMs ?? 1000 }),
    argv_json: JSON.stringify(value.argv),
    warnings_json: '[]',
    derived_from_task_id: null,
    derived_params_hash: null,
    log_path: logPath,
    created_by: 'cli',
    created_at: new Date().toISOString(),
  };
  withWriteTx(database, (seq) => {
    insertRenderTask(database, seq, row);
  });
  if (value.confirm) {
    confirmRender(database, row);
  }
  return row;
}

function confirmRender(database: Database, row: RenderTaskInsert): void {
  const queued = confirmDraftTask(database, row.id, {
    params_hash: row.params_hash,
    params_contract: row.params_contract,
    output_path: row.output_path,
    overwrite: row.overwrite,
    argv_json: row.argv_json,
    compile_meta_json: row.compile_meta_json,
    nowIso: new Date().toISOString(),
  });
  if (!queued) {
    throw new Error(`render ${row.id} could not be confirmed`);
  }
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 30_000,
  intervalMs = 50,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

function buildRunner(database: Database, root: string, events?: EventBus): TaskRunner {
  runner = createTaskRunner({
    db: database,
    dataDir: root,
    ffmpeg: { path: ffmpegPath as string, version: 'test', ffprobe: null },
    execution: { ...DEFAULT_CONFIG.execution, trial_timeout_seconds: 60 },
    events,
  });
  return runner;
}

function doneArgv(outputPath: string): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=320x240:rate=10:duration=1',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-an',
    '-f',
    'mp4',
    '-progress',
    'pipe:1',
    '-nostats',
    outputPath,
  ];
}

function pidAlive(pid: number): boolean {
  if (process.platform === 'win32') {
    const result = Bun.spawnSync({
      cmd: ['tasklist', '/FI', `PID eq ${pid}`, '/NH'],
      stdout: 'pipe',
      stderr: 'ignore',
    });
    const text = new TextDecoder().decode(result.stdout);
    return text.includes(String(pid));
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function childPidOf(row: { run_meta_json: string | null } | null): number | null {
  if (row?.run_meta_json === null || row === null) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(row.run_meta_json);
    if (typeof value !== 'object' || value === null) {
      return null;
    }
    const pid = (value as { child_pid?: unknown }).child_pid;
    return typeof pid === 'number' ? pid : null;
  } catch {
    return null;
  }
}

function slowArgvFor(outputPath: string, durationSeconds = 60): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-re',
    '-f',
    'lavfi',
    '-i',
    `testsrc=size=320x240:rate=10:duration=${durationSeconds}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-an',
    '-f',
    'mp4',
    '-progress',
    'pipe:1',
    '-nostats',
    outputPath,
  ];
}

describe.skipIf(!hasEncoder)('trial runner', () => {
  test('runs a queued trial to done and keeps the output', async () => {
    const root = tempDir('ffbeacon-runner-');
    const database = setup(root);
    insertSourceMedia(database, root);
    const outputPath = join(root, 'tmp', 'trials', 't_done.mp4');
    insertRow(database, root, {
      id: 't_done',
      argv: doneArgv(outputPath),
      outputName: 't_done.mp4',
    });

    const taskRunner = buildRunner(database, root);
    taskRunner.start();
    expect(await waitFor(() => getTaskById(database, 't_done')?.status === 'done')).toBe(true);

    const row = getTaskById(database, 't_done');
    expect(row?.output_bytes).toBeGreaterThan(0);
    expect(row?.started_at).not.toBeNull();
    expect(row?.finished_at).not.toBeNull();
    expect(existsSync(outputPath)).toBe(true);
    expect(existsSync(partialOutputPath(outputPath, 't_done'))).toBe(false);
    expect(existsSync(row?.log_path as string)).toBe(true);
    const log = readFileSync(row?.log_path as string, 'utf8');
    expect(log).toMatch(/===== FFBeacon trial t_done \| \d{4}-\d{2}-\d{2}T/);
    expect(log).toContain('build 0.2.0');
    expect(log).toContain('argv ');
    expect(log).toContain('===== exit 0');
    const runMeta = JSON.parse(row?.run_meta_json ?? '{}') as { build?: { version?: string } };
    expect(runMeta.build?.version).toBe('0.2.0');
  }, 60_000);

  test('a failed run leaves an existing deliverable byte-for-byte intact', async () => {
    const root = tempDir('ffbeacon-runner-atomic-');
    const database = setup(root);
    insertSourceMedia(database, root);
    const outputPath = join(root, 'tmp', 'trials', 't_existing.mp4');
    const argv = doneArgv(outputPath);
    argv[argv.indexOf('libx264')] = 'no_such_encoder';
    insertRow(database, root, {
      id: 't_existing',
      argv,
      outputName: 't_existing.mp4',
    });
    writeFileSync(outputPath, 'existing-deliverable');

    const taskRunner = buildRunner(database, root);
    taskRunner.start();
    expect(await waitFor(() => getTaskById(database, 't_existing')?.status === 'failed')).toBe(
      true,
    );
    expect(readFileSync(outputPath, 'utf8')).toBe('existing-deliverable');
    expect(existsSync(partialOutputPath(outputPath, 't_existing'))).toBe(false);
  }, 30_000);

  test('reports muxing and finalizing before done', async () => {
    const root = tempDir('ffbeacon-runner-phase-');
    const database = setup(root);
    insertSourceMedia(database, root);
    const outputPath = join(root, 'tmp', 'trials', 't_phase.mp4');
    insertRow(database, root, {
      id: 't_phase',
      argv: doneArgv(outputPath),
      outputName: 't_phase.mp4',
    });

    const phases: string[] = [];
    const events = createEventBus();
    events.subscribe((task) => {
      if (task.id === 't_phase' && task.phase !== null) {
        phases.push(task.phase);
      }
    });
    const taskRunner = buildRunner(database, root, events);
    taskRunner.start();
    expect(await waitFor(() => getTaskById(database, 't_phase')?.status === 'done')).toBe(true);
    events.close();

    const transitions = phases.filter((phase, index) => index === 0 || phase !== phases[index - 1]);
    expect(transitions).toEqual(['encoding', 'muxing', 'finalizing']);
  }, 60_000);

  test('records SSIM/PSNR metrics after a trial finishes', async () => {
    const root = tempDir('ffbeacon-metrics-');
    const database = setup(root);
    const facts = insertEncodedSourceMedia(database, root);
    const expanded = expandParams({});
    if (!expanded.ok) {
      throw new Error('default params should expand');
    }
    const sourcePath = join(root, 'source.mp4');
    const outputPath = join(root, 'tmp', 'trials', 't_metrics.mp4');
    mkdirSync(join(root, 'tmp', 'trials'), { recursive: true });
    mkdirSync(join(root, 'logs'), { recursive: true });
    const compiled = compileTrial({
      facts,
      params: expanded.params,
      sourcePath,
      outputPath,
      ffmpegPath: ffmpegPath as string,
      ffmpegVersion: 'test',
      capabilities: null,
    });
    if (!compiled.ok) {
      throw new Error(compiled.error.message);
    }
    withWriteTx(database, (seq) => {
      insertTrialTask(database, seq, {
        id: 't_metrics',
        group_id: 'g_metrics',
        media_id: 'm_test',
        preset_id: null,
        preset_name: null,
        source_path_snapshot: sourcePath,
        output_path: outputPath,
        params_json: JSON.stringify(expanded.params),
        params_hash: 'c'.repeat(64),
        params_contract: 1,
        compile_meta_json: JSON.stringify({
          compiled: compiled.compiled,
          compiler_version: compiled.compiled.compiler_version,
          ffmpeg_path: ffmpegPath,
          ffmpeg_version: 'test',
          capability_digest: null,
          duration_ms: compiled.duration_ms,
          warnings: compiled.warnings,
          metrics: true,
        }),
        argv_json: JSON.stringify(compiled.argv),
        warnings_json: '[]',
        log_path: join(root, 'logs', 't_metrics.log'),
        created_by: 'cli',
        created_at: new Date().toISOString(),
      });
    });

    const taskRunner = buildRunner(database, root);
    taskRunner.start();
    expect(await waitFor(() => getTaskById(database, 't_metrics')?.status === 'done')).toBe(true);

    const row = getTaskById(database, 't_metrics');
    const metrics = taskMetricsSchema.parse(JSON.parse(row?.metrics_json ?? 'null'));
    expect(metrics.ssim).toBeGreaterThan(0.9);
    expect(metrics.psnr).toBeGreaterThan(20);
    expect(metrics.bitrate_kbps).toBeGreaterThan(0);
    expect(metrics.measured_at).not.toBeNull();
    expect(metrics.reference.measure_ctx).toEqual({
      version: 1,
      sample_ranges: [{ start_ms: 0, end_ms: null }],
      reference_chain: 'format=yuv420p',
    });
    // The queue summary carries the score once it exists.
    expect(toTaskSummary(row as NonNullable<typeof row>).ssim).toBe(metrics.ssim);
    expect(existsSync(outputPath)).toBe(true);
  }, 60_000);

  test('cancels a running trial, kills the process and removes the partial file', async () => {
    const root = tempDir('ffbeacon-cancel-');
    const database = setup(root);
    insertSourceMedia(database, root);
    const outputPath = join(root, 'tmp', 'trials', 't_slow.mp4');
    const slowArgv = slowArgvFor(outputPath, 60);
    insertRow(database, root, {
      id: 't_slow',
      argv: slowArgv,
      outputName: 't_slow.mp4',
      durationMs: 60_000,
    });

    let spawnedPid = -1;
    runner = createTaskRunner({
      db: database,
      dataDir: root,
      ffmpeg: { path: ffmpegPath as string, version: 'test', ffprobe: null },
      execution: { ...DEFAULT_CONFIG.execution, trial_timeout_seconds: 120 },
      onSpawn: (_taskId, pid) => {
        spawnedPid = pid;
      },
    });
    runner.start();
    expect(await waitFor(() => getTaskById(database, 't_slow')?.status === 'running')).toBe(true);
    expect(await waitFor(() => spawnedPid > 0)).toBe(true);
    expect(await waitFor(() => childPidOf(getTaskById(database, 't_slow')) === spawnedPid)).toBe(
      true,
    );

    const canceled = cancelTasks(database, ['t_slow'], { runner });
    expect(canceled.tasks).toEqual([{ id: 't_slow', status: 'canceled' }]);
    expect(await waitFor(() => !pidAlive(spawnedPid), 15_000)).toBe(true);
    expect(await waitFor(() => !existsSync(outputPath), 10_000)).toBe(true);
    expect(await waitFor(() => !existsSync(partialOutputPath(outputPath, 't_slow')), 10_000)).toBe(
      true,
    );
    expect(getTaskById(database, 't_slow')?.finished_at).not.toBeNull();
  }, 60_000);

  test('an unopenable log fails as output_not_writable, not ffmpeg_failed', async () => {
    const root = tempDir('ffbeacon-logfail-');
    const database = setup(root);
    insertSourceMedia(database, root);
    insertRow(database, root, {
      id: 't_logfail',
      argv: doneArgv(join(root, 'tmp', 'trials', 't_logfail.mp4')),
      outputName: 't_logfail.mp4',
    });
    // A regular file where the log's parent directory should be.
    const blocker = join(root, 'not-a-dir');
    writeFileSync(blocker, 'x');
    database.run('UPDATE tasks SET log_path = ? WHERE id = ?', [
      join(blocker, 't_logfail.log'),
      't_logfail',
    ]);

    const taskRunner = buildRunner(database, root);
    taskRunner.start();
    expect(await waitFor(() => getTaskById(database, 't_logfail')?.status === 'failed')).toBe(true);
    const row = getTaskById(database, 't_logfail');
    expect(row?.error_code).toBe('output_not_writable');
    expect(JSON.parse(row?.error_json ?? '{}')).toMatchObject({
      details: { reason: 'log_open_failed' },
    });
  }, 30_000);

  test('a source that changed after probing fails with media_changed before spawning', async () => {
    const root = tempDir('ffbeacon-media-changed-');
    const database = setup(root);
    insertSourceMedia(database, root);
    database.run("UPDATE media SET size = size + 1 WHERE id = 'm_test'");
    const outputPath = join(root, 'tmp', 'trials', 't_changed.mp4');
    insertRow(database, root, {
      id: 't_changed',
      argv: doneArgv(outputPath),
      outputName: 't_changed.mp4',
    });

    const taskRunner = buildRunner(database, root);
    taskRunner.start();
    expect(await waitFor(() => getTaskById(database, 't_changed')?.status === 'failed')).toBe(true);
    expect(getTaskById(database, 't_changed')?.error_code).toBe('media_changed');
    expect(existsSync(outputPath)).toBe(false);
  }, 30_000);

  test('a trial that runs past its wall clock fails with timeout and drops the partial', async () => {
    const root = tempDir('ffbeacon-timeout-');
    const database = setup(root);
    insertSourceMedia(database, root);
    const outputPath = join(root, 'tmp', 'trials', 't_timeout.mp4');
    insertRow(database, root, {
      id: 't_timeout',
      argv: slowArgvFor(outputPath, 60),
      outputName: 't_timeout.mp4',
      durationMs: 60_000,
    });

    runner = createTaskRunner({
      db: database,
      dataDir: root,
      ffmpeg: { path: ffmpegPath as string, version: 'test', ffprobe: null },
      execution: { ...DEFAULT_CONFIG.execution, trial_timeout_seconds: 1 },
    });
    runner.start();
    expect(await waitFor(() => getTaskById(database, 't_timeout')?.status === 'failed')).toBe(true);
    expect(getTaskById(database, 't_timeout')?.error_code).toBe('timeout');
    expect(await waitFor(() => !existsSync(outputPath), 10_000)).toBe(true);
  }, 60_000);

  test('trial_concurrency caps running trials and unblocks the queue after a cancel', async () => {
    const root = tempDir('ffbeacon-concurrency-');
    const database = setup(root);
    insertSourceMedia(database, root);
    insertRow(database, root, {
      id: 't_a',
      argv: slowArgvFor(join(root, 'tmp', 'trials', 't_a.mp4'), 60),
      outputName: 't_a.mp4',
      durationMs: 60_000,
    });
    insertRow(database, root, {
      id: 't_b',
      argv: slowArgvFor(join(root, 'tmp', 'trials', 't_b.mp4'), 60),
      outputName: 't_b.mp4',
      durationMs: 60_000,
    });

    runner = createTaskRunner({
      db: database,
      dataDir: root,
      ffmpeg: { path: ffmpegPath as string, version: 'test', ffprobe: null },
      execution: { ...DEFAULT_CONFIG.execution, trial_concurrency: 1, trial_timeout_seconds: 120 },
    });
    runner.start();
    expect(await waitFor(() => getTaskById(database, 't_a')?.status === 'running')).toBe(true);
    expect(getTaskById(database, 't_b')?.status).toBe('queued');

    cancelTasks(database, ['t_a'], { runner });
    expect(await waitFor(() => getTaskById(database, 't_b')?.status === 'running', 45_000)).toBe(
      true,
    );
    cancelTasks(database, ['t_b'], { runner });
    expect(await waitFor(() => getTaskById(database, 't_b')?.status === 'canceled')).toBe(true);
  }, 120_000);

  test('a render draft is not picked up until it is confirmed', async () => {
    const root = tempDir('ffbeacon-render-draft-');
    const database = setup(root);
    insertSourceMedia(database, root);
    const written = insertRenderRow(database, root, {
      id: 't_render_draft',
      argv: doneArgv(join(root, 'out', 't_render_draft.mp4')),
      outputName: 't_render_draft.mp4',
      confirm: false,
    });

    const taskRunner = buildRunner(database, root);
    taskRunner.start();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getTaskById(database, 't_render_draft')?.status).toBe('draft');
    expect(taskRunner.activeCount()).toBe(0);
    expect(existsSync(written.output_path)).toBe(false);

    confirmRender(database, written);
    taskRunner.notify();
    expect(await waitFor(() => getTaskById(database, 't_render_draft')?.status === 'done')).toBe(
      true,
    );
    expect(getTaskById(database, 't_render_draft')?.confirmed_at).not.toBeNull();
    expect(existsSync(written.output_path)).toBe(true);
  }, 60_000);

  test('a queued render runs while the trial queue is full', async () => {
    const root = tempDir('ffbeacon-render-queue-');
    const database = setup(root);
    insertSourceMedia(database, root);
    insertRow(database, root, {
      id: 't_busy',
      argv: slowArgvFor(join(root, 'tmp', 'trials', 't_busy.mp4'), 60),
      outputName: 't_busy.mp4',
      durationMs: 60_000,
    });
    const written = insertRenderRow(database, root, {
      id: 't_render_now',
      argv: doneArgv(join(root, 'out', 't_render_now.mp4')),
      outputName: 't_render_now.mp4',
      confirm: true,
    });

    runner = createTaskRunner({
      db: database,
      dataDir: root,
      ffmpeg: { path: ffmpegPath as string, version: 'test', ffprobe: null },
      execution: {
        ...DEFAULT_CONFIG.execution,
        trial_concurrency: 1,
        render_concurrency: 1,
        trial_timeout_seconds: 120,
        render_timeout_seconds: 120,
      },
    });
    runner.start();
    expect(await waitFor(() => getTaskById(database, 't_busy')?.status === 'running')).toBe(true);
    expect(await waitFor(() => getTaskById(database, 't_render_now')?.status === 'done')).toBe(
      true,
    );
    expect(getTaskById(database, 't_busy')?.status).toBe('running');
    expect(existsSync(written.output_path)).toBe(true);

    cancelTasks(database, ['t_busy'], { runner });
    expect(await waitFor(() => getTaskById(database, 't_busy')?.status === 'canceled')).toBe(true);
  }, 120_000);
});

describe('ffmpeg stderr classification (interface.md §6)', () => {
  test('unknown encoder / encoder not found map to encoder_missing', () => {
    expect(classifyFfmpegFailure("Unknown encoder 'libx265'")?.code).toBe('encoder_missing');
    expect(
      classifyFfmpegFailure('Encoder (codec hevc) not found for output stream #0:0')?.code,
    ).toBe('encoder_missing');
  });

  test('missing filters map to filter_missing', () => {
    expect(classifyFfmpegFailure('No such filter: zscale')?.code).toBe('filter_missing');
    expect(
      classifyFfmpegFailure("Error initializing filter 'scale' with args 'iw*2:ih': oops")?.code,
    ).toBe('filter_missing');
    expect(classifyFfmpegFailure('Failed to configure filter complex')?.code).toBe(
      'filter_missing',
    );
  });

  test('disk and permission failures keep their own codes', () => {
    expect(
      classifyFfmpegFailure('av_interleaved_write_frame(): No space left on device')?.code,
    ).toBe('disk_full');
    expect(
      classifyFfmpegFailure('Error opening output file D:\\out.mp4: Permission denied')?.code,
    ).toBe('output_not_writable');
  });

  test('anything unrecognised stays unclassified', () => {
    expect(classifyFfmpegFailure('Conversion failed!')).toBeNull();
    expect(classifyFfmpegFailure('')).toBeNull();
  });
});

describe('queue state without ffmpeg', () => {
  test('cancels a queued trial without touching the queue', async () => {
    const root = tempDir('ffbeacon-cancel-queued-');
    const database = setup(root);
    insertRow(database, root, {
      id: 't_queued',
      argv: doneArgv(join(root, 'tmp', 'trials', 't_queued.mp4')),
      outputName: 't_queued.mp4',
    });

    const canceled = cancelTasks(database, ['t_queued']);
    expect(canceled.tasks[0]?.status).toBe('canceled');
    expect(getTaskById(database, 't_queued')?.status).toBe('canceled');
  });

  test('boot recovery fails a running row instead of retrying it', async () => {
    const root = tempDir('ffbeacon-recovery-');
    const database = setup(root);
    insertRow(database, root, {
      id: 't_stale',
      argv: doneArgv(join(root, 'tmp', 'trials', 't_stale.mp4')),
      outputName: 't_stale.mp4',
    });
    database.run("UPDATE tasks SET status = 'running' WHERE id = 't_stale'");
    const outputPath = join(root, 'tmp', 'trials', 't_stale.mp4');
    writeFileSync(partialOutputPath(outputPath, 't_stale'), 'half-written');

    expect(await recoverInterruptedTasks(database)).toBe(1);
    expect(existsSync(partialOutputPath(outputPath, 't_stale'))).toBe(false);
    const row = getTaskById(database, 't_stale');
    expect(row?.status).toBe('failed');
    expect(row?.error_code).toBe('interrupted');
    expect(JSON.parse(row?.error_json ?? '{}')).toMatchObject({
      details: { reason: 'server_restart' },
    });
    expect(row?.warnings_json).not.toContain('retried_after_interruption');
  });

  test('boot recovery reaps the recorded child pid', async () => {
    const root = tempDir('ffbeacon-recovery-pid-');
    const database = setup(root);
    insertRow(database, root, {
      id: 't_orphan',
      argv: doneArgv(join(root, 'tmp', 'trials', 't_orphan.mp4')),
      outputName: 't_orphan.mp4',
    });
    const child = Bun.spawn({
      cmd: [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
      stdout: 'ignore',
      stderr: 'ignore',
    });
    database.run("UPDATE tasks SET status = 'running', run_meta_json = ? WHERE id = 't_orphan'", [
      JSON.stringify({ child_pid: child.pid }),
    ]);

    expect(await recoverInterruptedTasks(database)).toBe(1);
    expect(await waitFor(() => !pidAlive(child.pid), 15_000)).toBe(true);
    await child.exited;
  }, 20_000);
});
