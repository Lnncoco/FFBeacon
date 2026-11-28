import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_CONFIG, tmpCleanupDataSchema } from '@ffbeacon/contract';
import { cleanupTrialTemp } from '../src/server/service/tmp';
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

const OLD = '2026-11-20T00:00:00.000Z';
const FRESH = '2026-11-23T06:00:00.000Z';
const NOW = Date.parse('2026-11-23T12:00:00.000Z');

let seqCounter = 10;

interface RowSpec {
  id: string;
  seq?: number;
  kind?: string;
  status?: string;
  group?: string | null;
  output?: string | null;
  created?: string;
  finished?: string | null;
  derivedFrom?: string | null;
}

function addRow(harness: Harness, spec: RowSpec): RowSpec {
  const row: RowSpec = {
    seq: seqCounter++,
    kind: 'trial',
    status: 'done',
    group: 'g_a',
    output: null,
    created: OLD,
    finished: OLD,
    derivedFrom: null,
    ...spec,
  };
  const output = row.output ?? writeArtifact(harness, row.id);
  harness.ctx.db.run(
    `INSERT INTO tasks (
       id, seq, kind, status, group_id, output_path, derived_from_task_id,
       created_at, finished_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.seq ?? 0,
      row.kind ?? 'trial',
      row.status ?? 'done',
      row.group ?? null,
      output,
      row.derivedFrom ?? null,
      row.created ?? OLD,
      row.finished ?? null,
    ],
  );
  return { ...row, output };
}

function writeArtifact(harness: Harness, id: string, bytes = 1024): string {
  return writeTempFile(join(harness.root, 'tmp', 'trials'), `${id}.mp4`, 'x'.repeat(bytes));
}

function artifactExists(path: string | null | undefined): boolean {
  return path !== null && path !== undefined && existsSync(path);
}

describe('cleanupTrialTemp', () => {
  test('retention keeps the newest done per group, fresh outputs and live rows', () => {
    const harness = makeHarness();
    const orphan = writeArtifact(harness, 't_orphan');
    const older = addRow(harness, { id: 't_a1', group: 'g_a', seq: 1 });
    const newest = addRow(harness, { id: 't_a2', group: 'g_a', seq: 2 });
    const fresh = addRow(harness, { id: 't_b1', group: 'g_b', seq: 3, finished: FRESH });
    const failed = addRow(harness, { id: 't_f1', group: 'g_c', status: 'failed' });
    const queued = addRow(harness, {
      id: 't_q1',
      group: 'g_d',
      status: 'queued',
      finished: null,
    });
    const running = addRow(harness, {
      id: 't_r1',
      group: 'g_e',
      status: 'running',
      finished: null,
    });
    const delivered = addRow(harness, { id: 't_deliver', kind: 'render', group: null });

    const result = cleanupTrialTemp(harness.ctx.db, harness.root, { now: NOW });

    expect(result.mode).toBe('retention');
    expect(result.removed_files).toBe(3);
    expect(result.kept_files).toBe(5);
    expect(artifactExists(orphan)).toBe(false);
    expect(artifactExists(older.output)).toBe(false);
    expect(artifactExists(failed.output)).toBe(false);
    expect(artifactExists(newest.output)).toBe(true);
    expect(artifactExists(fresh.output)).toBe(true);
    expect(artifactExists(queued.output)).toBe(true);
    expect(artifactExists(running.output)).toBe(true);
    expect(artifactExists(delivered.output)).toBe(true);
  });

  test('a live render draft pins a superseded trial artifact until it is rejected', () => {
    const harness = makeHarness();
    const older = addRow(harness, { id: 't_p1', group: 'g_p', seq: 1 });
    const newer = addRow(harness, { id: 't_p2', group: 'g_p', seq: 2 });
    addRow(harness, {
      id: 't_draft',
      kind: 'render',
      status: 'draft',
      group: null,
      seq: 3,
      finished: null,
      derivedFrom: 't_p1',
    });

    let result = cleanupTrialTemp(harness.ctx.db, harness.root, { now: NOW });
    expect(result.removed_files).toBe(0);
    expect(artifactExists(older.output)).toBe(true);

    harness.ctx.db.run("UPDATE tasks SET status = 'rejected' WHERE id = 't_draft'");
    result = cleanupTrialTemp(harness.ctx.db, harness.root, { now: NOW });
    expect(result.removed_files).toBe(1);
    expect(artifactExists(older.output)).toBe(false);
    expect(artifactExists(newer.output)).toBe(true);
  });

  test('mode=all removes done outputs but keeps live and pinned artifacts', () => {
    const harness = makeHarness();
    const older = addRow(harness, { id: 't_a1', group: 'g_a', seq: 1 });
    const newest = addRow(harness, { id: 't_a2', group: 'g_a', seq: 2 });
    const pinned = addRow(harness, { id: 't_p1', group: 'g_p', seq: 3 });
    addRow(harness, {
      id: 't_draft',
      kind: 'render',
      status: 'draft',
      group: null,
      seq: 4,
      finished: null,
      derivedFrom: 't_p1',
    });
    const queued = addRow(harness, {
      id: 't_q1',
      group: 'g_q',
      status: 'queued',
      seq: 5,
      finished: null,
    });

    const result = cleanupTrialTemp(harness.ctx.db, harness.root, { mode: 'all', now: NOW });

    expect(result.mode).toBe('all');
    expect(result.removed_files).toBe(2);
    expect(artifactExists(older.output)).toBe(false);
    expect(artifactExists(newest.output)).toBe(false);
    expect(artifactExists(pinned.output)).toBe(true);
    expect(artifactExists(queued.output)).toBe(true);
  });

  test('task logs follow artifact retention and raw logs expire after 7 days', () => {
    const harness = makeHarness();
    const failed = addRow(harness, { id: 't_log', group: 'g_log', status: 'failed' });
    const logsDir = join(harness.root, 'logs');
    const rawDir = join(logsDir, 'raw');
    mkdirSync(rawDir, { recursive: true });
    const taskLog = join(logsDir, 't_log.log');
    writeFileSync(taskLog, 'stale task log');
    const oldRaw = join(rawDir, 'raw_old.log');
    const freshRaw = join(rawDir, 'raw_fresh.log');
    writeFileSync(oldRaw, 'old raw log');
    writeFileSync(freshRaw, 'fresh raw log');
    const eightDaysAgo = new Date(NOW - 8 * 24 * 60 * 60 * 1000);
    utimesSync(oldRaw, eightDaysAgo, eightDaysAgo);
    const oneDayAgo = new Date(NOW - 24 * 60 * 60 * 1000);
    utimesSync(freshRaw, oneDayAgo, oneDayAgo);

    const result = cleanupTrialTemp(harness.ctx.db, harness.root, { now: NOW });

    expect(artifactExists(failed.output)).toBe(false);
    expect(existsSync(taskLog)).toBe(false);
    expect(existsSync(oldRaw)).toBe(false);
    expect(existsSync(freshRaw)).toBe(true);
    expect(result.removed_files).toBe(3);
  });
});

describe('trial capacity reservations', () => {
  function capacityHarness(): Harness {
    const harness = makeHarness({
      ffmpeg: { path: 'C:/bin/ffmpeg.exe', version: '9.0', ffprobe: null },
    });
    harness.ctx.execution = { ...DEFAULT_CONFIG.execution, max_temp_bytes: 300_000 };
    return harness;
  }

  async function postTrial(harness: Harness, body: unknown): Promise<Response> {
    return harness.app.request('/api/trial', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  test('a batch that would exceed the temp limit fails before any row is written', async () => {
    const harness = capacityHarness();
    const media = insertTestMedia(harness);

    const response = await postTrial(harness, { media_id: media.id, params: [{}, {}] });
    expect(response.status).toBe(507);
    const envelope = await readEnvelope(response);
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('disk_full');
    expect(envelope.error?.details.reserved_bytes).toBe(250_000);

    const count = harness.ctx.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM tasks').get();
    expect(count?.n).toBe(0);
  });

  test('queued trials reserve space for later requests', async () => {
    const harness = capacityHarness();
    const media = insertTestMedia(harness);

    const first = await postTrial(harness, { media_id: media.id, params: {} });
    expect(first.status).toBe(201);

    const second = await postTrial(harness, { media_id: media.id, params: {} });
    expect(second.status).toBe(507);
    const envelope = await readEnvelope(second);
    expect(envelope.error?.code).toBe('disk_full');
    expect(envelope.error?.details.reserved_bytes).toBe(250_000);
    expect(envelope.error?.details.limit_bytes).toBe(300_000);
  });

  test('manual cleanup frees space for a new trial', async () => {
    const harness = capacityHarness();
    insertTestMedia(harness, { id: 'm_tight' });
    const artifact = writeTempFile(
      join(harness.root, 'tmp', 'trials'),
      't_big.mp4',
      'x'.repeat(60_000),
    );
    addRow(harness, { id: 't_big', group: 'g_big', output: artifact });

    // 60 KB on disk + a 250 KB source estimate exceeds the 300 KB ceiling.
    const before = await postTrial(harness, { media_id: 'm_tight', params: {} });
    expect(before.status).toBe(507);

    const cleanup = await harness.app.request('/api/tmp/cleanup', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'all' }),
    });
    expect(cleanup.status).toBe(200);
    const cleaned = tmpCleanupDataSchema.parse((await readEnvelope(cleanup)).data);
    expect(cleaned.removed_files).toBe(1);

    const after = await postTrial(harness, { media_id: 'm_tight', params: {} });
    expect(after.status).toBe(201);
  });
});

describe('POST /api/tmp/cleanup', () => {
  async function postCleanup(harness: Harness, body: unknown): Promise<Response> {
    return harness.app.request('/api/tmp/cleanup', {
      method: 'POST',
      headers: { ...bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  test('requires a credential', async () => {
    const harness = makeHarness();
    const response = await harness.app.request('/api/tmp/cleanup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'retention' }),
    });
    expect(response.status).toBe(401);
  });

  test('rejects an unknown mode', async () => {
    const harness = makeHarness();
    const response = await postCleanup(harness, { mode: 'everything' });
    expect(response.status).toBe(400);
    expect((await readEnvelope(response)).error?.code).toBe('parameter_invalid');
  });

  test('sweeps orphans and failed partials and reports usage', async () => {
    const harness = makeHarness();
    writeArtifact(harness, 't_orphan');
    addRow(harness, { id: 't_failed', group: 'g_f', status: 'failed' });
    const queued = addRow(harness, {
      id: 't_queued',
      group: 'g_q',
      status: 'queued',
      finished: null,
    });
    expect(statSync(queued.output as string).size).toBe(1024);

    const response = await postCleanup(harness, {});
    expect(response.status).toBe(200);
    const data = tmpCleanupDataSchema.parse((await readEnvelope(response)).data);
    expect(data.mode).toBe('retention');
    expect(data.removed_files).toBe(2);
    expect(data.kept_files).toBe(1);
    expect(data.used_bytes).toBe(1024);
    expect(data.limit_bytes).toBeGreaterThan(0);
  });
});
