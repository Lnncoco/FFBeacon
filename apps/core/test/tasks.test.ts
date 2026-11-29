import type { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { openDatabase } from '../src/server/db';
import {
  listTasks,
  toTaskSummary,
  updateTaskPhase,
  updateTaskProgress,
} from '../src/server/repo/tasks';
import { listTaskSummaries, parseTaskQuery, readTaskDetail } from '../src/server/service/tasks';
import { cleanupAll, sampleFacts, tempDir } from './support';

afterEach(cleanupAll);

function freshDb(): Database {
  const dir = tempDir('ffbeacon-tasks-');
  return openDatabase(join(dir, 'test.db'));
}

interface TaskSeed {
  id: string;
  seq: number;
  kind?: string;
  status?: string;
  group_id?: string | null;
  media_id?: string | null;
  source_path_snapshot?: string | null;
  output_path?: string | null;
  progress?: number | null;
  phase?: string | null;
  metrics_json?: string | null;
  error_code?: string | null;
  error_json?: string | null;
  warnings_json?: string | null;
  compile_meta_json?: string | null;
  params_json?: string | null;
  params_hash?: string | null;
  params_contract?: number | null;
  argv_json?: string | null;
  created_by?: string | null;
  created_at?: string;
  finished_at?: string | null;
}

function insertTask(db: Database, seed: TaskSeed): void {
  const or = <T>(value: T | undefined, fallback: T): T => (value === undefined ? fallback : value);
  db.run(
    `INSERT INTO tasks (
       id, seq, kind, status, group_id, media_id, source_path_snapshot, output_path,
       progress, phase, metrics_json, error_code, error_json, warnings_json,
       compile_meta_json, params_json, params_hash, params_contract, argv_json,
       created_by, created_at, finished_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      seed.id,
      seed.seq,
      seed.kind ?? 'trial',
      seed.status ?? 'running',
      seed.group_id ?? 'g_1',
      seed.media_id ?? null,
      or(seed.source_path_snapshot, 'C:/v/a.mp4'),
      or(seed.output_path, 'C:/v/a.ffbeacon.mp4'),
      seed.progress ?? 0.5,
      seed.phase ?? 'encoding',
      seed.metrics_json ?? null,
      seed.error_code ?? null,
      seed.error_json ?? null,
      seed.warnings_json ?? '[]',
      seed.compile_meta_json ?? null,
      seed.params_json ?? null,
      seed.params_hash ?? null,
      seed.params_contract ?? null,
      seed.argv_json ?? '[]',
      seed.created_by ?? 'cli',
      seed.created_at ?? '2026-11-19T00:00:00.000Z',
      seed.finished_at ?? null,
    ],
  );
}

function insertMediaRow(db: Database, id: string): void {
  db.run(
    `INSERT INTO media (id, seq, path, real_path, size, mtime_ms, fingerprint_sha256, facts_json, probed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      1,
      'C:/v/a.mp4',
      'C:/v/a.mp4',
      250_000,
      1_700_000_000_000,
      'fp_1',
      JSON.stringify(sampleFacts),
      '2026-11-19T00:00:00.000Z',
      '2026-11-19T00:00:00.000Z',
    ],
  );
}

describe('status read model', () => {
  test('orders by seq ascending and applies kind, group and ids filters', () => {
    const db = freshDb();
    insertTask(db, { id: 't_3', seq: 3, kind: 'render', group_id: 'g_2' });
    insertTask(db, { id: 't_1', seq: 1, kind: 'trial', group_id: 'g_1' });
    insertTask(db, { id: 't_2', seq: 2, kind: 'trial', group_id: 'g_2' });

    const all = listTaskSummaries(db, { limit: 10 });
    expect(all.tasks.map((task) => task.id)).toEqual(['t_1', 't_2', 't_3']);

    const trials = listTaskSummaries(db, { limit: 10, kind: 'trial' });
    expect(trials.tasks.map((task) => task.id)).toEqual(['t_1', 't_2']);

    const group2 = listTaskSummaries(db, { limit: 10, group: 'g_2' });
    expect(group2.tasks.map((task) => task.id)).toEqual(['t_2', 't_3']);

    const ids = listTaskSummaries(db, { limit: 10, ids: ['t_3', 't_1'] });
    expect(ids.tasks.map((task) => task.id)).toEqual(['t_1', 't_3']);
  });

  test('pagination walks every row once without gaps or repeats', () => {
    const db = freshDb();
    for (let seq = 1; seq <= 25; seq += 1) {
      insertTask(db, { id: `t_${seq}`, seq });
    }

    const seen: number[] = [];
    let since = 0;
    let pages = 0;
    for (;;) {
      const page = listTaskSummaries(db, { limit: 7, since });
      pages += 1;
      seen.push(...page.tasks.map((task) => task.seq));
      if (!page.has_more) {
        break;
      }
      expect(page.next_seq).toBe(page.tasks.at(-1)?.seq ?? -1);
      since = page.next_seq;
      expect(pages).toBeLessThan(10);
    }
    expect(seen).toEqual(Array.from({ length: 25 }, (_, index) => index + 1));
    expect(pages).toBe(4);
  });

  test('the first page without since is the newest rows, not the oldest', () => {
    const db = freshDb();
    for (let seq = 1; seq <= 12; seq += 1) {
      insertTask(db, { id: `t_${seq}`, seq });
    }

    const page = listTaskSummaries(db, { limit: 5 });
    // Ascending inside the page, but the page is the tail of the table.
    expect(page.tasks.map((task) => task.seq)).toEqual([8, 9, 10, 11, 12]);
    expect(page.next_seq).toBe(12);
    expect(page.has_more).toBe(true);

    const wholeTable = listTaskSummaries(db, { limit: 12 });
    expect(wholeTable.tasks.map((task) => task.seq)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    );
    expect(wholeTable.has_more).toBe(false);
  });

  test('next_seq/has_more are exact at the page boundary', () => {
    const db = freshDb();
    insertTask(db, { id: 't_1', seq: 1 });
    insertTask(db, { id: 't_2', seq: 2 });

    const full = listTasks(db, { limit: 2 });
    expect(full.hasMore).toBe(false);
    expect(full.nextSeq).toBe(2);

    // Without since the page is the newest row; `has_more` means older rows.
    const cut = listTasks(db, { limit: 1 });
    expect(cut.hasMore).toBe(true);
    expect(cut.nextSeq).toBe(2);
    expect(cut.rows.map((row) => row.seq)).toEqual([2]);

    // With since it stays forward pagination over the older rows.
    const forward = listTasks(db, { limit: 1, since: 0 });
    expect(forward.hasMore).toBe(true);
    expect(forward.nextSeq).toBe(1);
    expect(forward.rows.map((row) => row.seq)).toEqual([1]);
  });

  test('an empty page keeps the caller since so polling never rewinds', () => {
    const db = freshDb();
    const empty = listTaskSummaries(db, { limit: 10 });
    expect(empty).toEqual({ next_seq: 0, has_more: false, tasks: [] });

    const caughtUp = listTaskSummaries(db, { limit: 10, since: 42 });
    expect(caughtUp).toEqual({ next_seq: 42, has_more: false, tasks: [] });
  });

  test('summary derives terminal/next_action, names, ssim and defaults', () => {
    const db = freshDb();
    insertTask(db, {
      id: 't_1',
      seq: 1,
      status: 'done',
      metrics_json: JSON.stringify({ ssim: 0.98, output_bytes: 10 }),
      created_by: '  ',
      finished_at: '2026-11-19T00:01:00.000Z',
    });
    insertTask(db, { id: 't_2', seq: 2, status: 'draft' });
    insertTask(db, { id: 't_3', seq: 3, status: 'unknown-status', error_code: 'not_a_code' });

    const page = listTaskSummaries(db, { limit: 10 });
    const [done, draft, unknown] = page.tasks;
    expect(done).toMatchObject({
      terminal: true,
      next_action: null,
      source_name: 'a.mp4',
      output_name: 'a.ffbeacon.mp4',
      ssim: 0.98,
      created_by: 'cli',
    });
    expect(draft).toMatchObject({ terminal: false, next_action: 'confirm' });
    expect(unknown).toMatchObject({ status: 'failed', terminal: true, error_code: null });
    expect(page.tasks.every((task) => !('source_path' in task))).toBe(true);
  });

  test('a 50-row page stays path free and each summary is small', () => {
    const db = freshDb();
    for (let seq = 1; seq <= 50; seq += 1) {
      insertTask(db, { id: `t_${seq}`, seq });
    }
    const page = listTaskSummaries(db, { limit: 50 });
    const payload = JSON.stringify(page);
    // docs/interface.md §4.7 keeps paths, params and logs out of TaskSummary.
    // The size checks guard against accidentally embedding them later.
    for (const task of page.tasks) {
      expect(Buffer.byteLength(JSON.stringify(task), 'utf8')).toBeLessThan(1024);
    }
    expect(Buffer.byteLength(payload, 'utf8')).toBeLessThan(24 * 1024);
    expect(payload.includes('C:/v/')).toBe(false);
    expect(payload.includes('"path"')).toBe(false);
  });

  test('invalid filters are parameter_invalid with field details', () => {
    expect(() => parseTaskQuery({ kind: 'preview' })).toThrow(
      expect.objectContaining({ code: 'parameter_invalid' }),
    );
    try {
      parseTaskQuery({ group: ' ', ids: 'a,,b', since: '-1', limit: '0' });
      throw new Error('expected failure');
    } catch (error) {
      const details = (error as { details: { fields: Array<{ field: string }> } }).details;
      expect(details.fields.map((entry) => entry.field)).toEqual([
        'group',
        'ids',
        'since',
        'limit',
      ]);
    }
    expect(parseTaskQuery({})).toEqual({ limit: 200 });
    expect(parseTaskQuery({ ids: 'a,a,b', since: '3', limit: '5' })).toEqual({
      ids: ['a', 'b'],
      since: 3,
      limit: 5,
    });
  });
});

describe('show read model', () => {
  test('embeds media facts and flattens compile metadata', () => {
    const db = freshDb();
    insertMediaRow(db, 'm_1');
    insertTask(db, {
      id: 't_1',
      seq: 1,
      status: 'done',
      media_id: 'm_1',
      params_json: JSON.stringify({ video: { codec: 'h264' } }),
      params_hash: 'hash',
      params_contract: 1,
      compile_meta_json: JSON.stringify({
        compiled: {
          encoder: 'libx264',
          quality_option: '-crf',
          quality_value: 23,
          speed_option: '-preset',
          speed_value: 'medium',
          derived_flags: [],
          advanced_flags: [],
        },
        compiler_version: 1,
        ffmpeg_path: 'C:/bin/ffmpeg.exe',
        ffmpeg_version: '9.0',
        capability_digest: 'digest',
      }),
      argv_json: JSON.stringify(['-hide_banner', '-i', 'C:/v/a.mp4']),
      metrics_json: JSON.stringify({
        output_bytes: 10,
        bitrate_kbps: 20,
        ssim: 0.99,
        psnr: null,
        reference: {},
        target_hit: null,
        measured_at: null,
      }),
      warnings_json: JSON.stringify([{ code: 'vfr_converted', message: 'converted' }]),
      error_json: JSON.stringify({
        code: 'ffmpeg_missing',
        message: 'missing',
        hint: 'install it',
        details: {},
      }),
      finished_at: '2026-11-19T00:01:00.000Z',
    });

    const detail = readTaskDetail(db, 't_1');
    expect(detail.media?.media_id).toBe('m_1');
    expect(detail.media?.facts.width).toBe(1920);
    expect(detail.compiled).toMatchObject({
      encoder: 'libx264',
      quality_value: 23,
      compiler_version: 1,
      ffmpeg_path: 'C:/bin/ffmpeg.exe',
      ffmpeg_version: '9.0',
      capability_digest: 'digest',
    });
    expect(detail.argv).toEqual(['-hide_banner', '-i', 'C:/v/a.mp4']);
    expect(detail.metrics?.ssim).toBe(0.99);
    expect(detail.warnings).toEqual([{ code: 'vfr_converted', message: 'converted' }]);
    expect(detail.error?.code).toBe('ffmpeg_missing');
    expect(detail.review).toEqual({ note: null, reviewed_at: null, confirmed_at: null });
    expect(detail.log_tail).toEqual([]);
    expect(detail.overwrite).toBe(false);
    expect(detail.source_path).toBe('C:/v/a.mp4');
    expect(detail.output_path).toBe('C:/v/a.ffbeacon.mp4');
  });

  test('Phase 1A rows keep every field present as null or empty', () => {
    const db = freshDb();
    insertTask(db, { id: 't_1', seq: 1, status: 'draft', output_path: null });
    const detail = readTaskDetail(db, 't_1');
    expect(detail).toMatchObject({
      summary: { id: 't_1', status: 'draft', next_action: 'confirm' },
      media: null,
      params: null,
      params_hash: null,
      params_contract: null,
      compiled: null,
      argv: [],
      metrics: null,
      warnings: [],
      error: null,
      review: { note: null, reviewed_at: null, confirmed_at: null },
      log_tail: [],
      log_path: null,
      source_path: 'C:/v/a.mp4',
      output_path: null,
      overwrite: false,
      derived_from_task_id: null,
    });
    expect(Object.keys(detail).sort()).toEqual(
      [
        'argv',
        'build',
        'compiled',
        'derived_from_task_id',
        'derived_params_hash',
        'error',
        'log_path',
        'log_tail',
        'media',
        'metrics',
        'output_media',
        'output_path',
        'overwrite',
        'params',
        'params_contract',
        'params_hash',
        'review',
        'source_path',
        'summary',
        'warnings',
      ].sort(),
    );
  });

  test('a media row with unusable facts degrades to media:null instead of failing', () => {
    const db = freshDb();
    insertMediaRow(db, 'm_1');
    db.run("UPDATE media SET facts_json = '{\"width\": 1}' WHERE id = 'm_1'");
    insertTask(db, { id: 't_1', seq: 1, status: 'draft', media_id: 'm_1' });
    expect(readTaskDetail(db, 't_1').media).toBeNull();
  });

  test('unknown ids are not_found with a task hint', () => {
    const db = freshDb();
    try {
      readTaskDetail(db, 't_missing');
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'not_found',
        details: { reason: 'task_not_found' },
      });
    }
  });
});

describe('task summary projection', () => {
  test('an invalid stored status projects as failed rather than leaking a string', () => {
    const db = freshDb();
    insertTask(db, { id: 't_1', seq: 1, status: 'bogus' });
    const row = db
      .query<Parameters<typeof toTaskSummary>[0], []>('SELECT * FROM tasks LIMIT 1')
      .get();
    if (!row) {
      throw new Error('row missing');
    }
    const summary = toTaskSummary(row);
    expect(summary.status).toBe('failed');
    expect(summary.terminal).toBe(true);
    expect(summary.next_action).toBeNull();
  });
});

describe('phase write model', () => {
  test('moves a running row to muxing and keeps progress, speed and eta', () => {
    const db = freshDb();
    insertTask(db, { id: 't_1', seq: 1, phase: 'encoding' });
    db.run("UPDATE tasks SET speed = 1.5, eta_seconds = 9 WHERE id = 't_1'");
    db.run('UPDATE meta SET seq = 10 WHERE id = 1');

    const row = updateTaskPhase(db, 't_1', 'muxing', ['probing', 'encoding']);
    expect(row?.phase).toBe('muxing');
    expect(row?.progress).toBe(0.5);
    expect(row?.speed).toBe(1.5);
    expect(row?.eta_seconds).toBe(9);
    expect(row?.seq).toBe(11);
  });

  test('a late progress=end cannot move finalizing back to muxing', () => {
    const db = freshDb();
    insertTask(db, { id: 't_1', seq: 1, phase: 'finalizing' });

    expect(updateTaskPhase(db, 't_1', 'muxing', ['probing', 'encoding'])).toBeNull();
    const row = db
      .query<{ phase: string | null }, []>("SELECT phase FROM tasks WHERE id = 't_1'")
      .get();
    expect(row).toEqual({ phase: 'finalizing' });
  });

  test('finalizing is written from muxing or from an encoder phase', () => {
    const db = freshDb();
    insertTask(db, { id: 't_1', seq: 1, phase: 'muxing' });
    insertTask(db, { id: 't_2', seq: 2, phase: 'encoding' });

    expect(updateTaskPhase(db, 't_1', 'finalizing', ['probing', 'encoding', 'muxing'])?.phase).toBe(
      'finalizing',
    );
    expect(updateTaskPhase(db, 't_2', 'finalizing', ['probing', 'encoding', 'muxing'])?.phase).toBe(
      'finalizing',
    );
  });

  test('progress writes can set verifying and later remain running', () => {
    const db = freshDb();
    insertTask(db, { id: 't_1', seq: 1, phase: 'finalizing' });

    const row = updateTaskProgress(db, 't_1', {
      progress: 1,
      speed: null,
      eta_seconds: null,
      phase: 'verifying',
    });
    expect(row?.status).toBe('running');
    expect(row?.phase).toBe('verifying');
    expect(row?.progress).toBe(1);
  });

  test('a terminal row is not reopened by a late phase write', () => {
    const db = freshDb();
    insertTask(db, { id: 't_1', seq: 1, status: 'done', phase: 'encoding' });

    expect(updateTaskPhase(db, 't_1', 'muxing', ['probing', 'encoding'])).toBeNull();
    const row = db
      .query<{ status: string; phase: string | null }, []>(
        "SELECT status, phase FROM tasks WHERE id = 't_1'",
      )
      .get();
    expect(row).toEqual({ status: 'done', phase: 'encoding' });
  });
});
