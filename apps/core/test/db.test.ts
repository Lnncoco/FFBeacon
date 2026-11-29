import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DB_SCHEMA_VERSION, PARAMS_CONTRACT } from '@ffbeacon/contract';
import { bumpSeq, openDatabase, readCounts, readMeta, withWriteTx } from '../src/server/db';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function tempDb(): { db: Database; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'ffbeacon-db-'));
  const db = openDatabase(join(dir, 'test.db'));
  cleanups.push(() => {
    try {
      db.close();
    } catch {
      // already closed by the test
    }
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  return { db, dir };
}

describe('meta.seq', () => {
  test('initialises meta with seq=0 and the contract versions', () => {
    const { db } = tempDb();
    expect(readMeta(db)).toEqual({
      seq: 0,
      schema_version: DB_SCHEMA_VERSION,
      params_contract: PARAMS_CONTRACT,
    });
  });

  test('allocates a monotonic seq inside a write transaction', () => {
    const { db } = tempDb();
    expect(withWriteTx(db, (seq) => seq)).toBe(1);
    expect(withWriteTx(db, (seq) => seq)).toBe(2);
    expect(withWriteTx(db, (seq) => seq)).toBe(3);
    expect(readMeta(db).seq).toBe(3);
  });

  test('rolls the seq back when the transaction throws', () => {
    const { db } = tempDb();
    expect(() =>
      withWriteTx(db, () => {
        throw new Error('write failed');
      }),
    ).toThrow('write failed');
    expect(readMeta(db).seq).toBe(0);

    // The next successful write starts at 1; there are no gaps.
    expect(withWriteTx(db, (seq) => seq)).toBe(1);
  });

  test('bumpSeq is only meaningful inside a transaction and persists on commit', () => {
    const { db } = tempDb();
    db.exec('BEGIN IMMEDIATE');
    expect(bumpSeq(db)).toBe(1);
    db.exec('COMMIT');
    expect(readMeta(db).seq).toBe(1);
  });

  test('reopening the database keeps the sequence', () => {
    const { db, dir } = tempDb();
    withWriteTx(db, (seq) => seq);
    withWriteTx(db, (seq) => seq);
    db.close();

    const reopened = openDatabase(join(dir, 'test.db'));
    cleanups.push(() => reopened.close());
    expect(readMeta(reopened).seq).toBe(2);
  });

  test('uses WAL journal mode', () => {
    const { db } = tempDb();
    const row = db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get();
    expect(row?.journal_mode).toBe('wal');
  });
});

describe('task counts', () => {
  test('returns zeros before any task exists', () => {
    const { db } = tempDb();
    expect(readCounts(db)).toEqual({ drafts: 0, queued: 0, running: 0 });
  });

  test('counts drafts, queued and running once the table exists', () => {
    const { db } = tempDb();
    const insert = db.prepare(
      `INSERT INTO tasks (id, seq, kind, status, created_at)
       VALUES (?, ?, 'trial', ?, '2026-11-19T00:00:00.000Z')`,
    );
    let seq = 0;
    for (const [id, status] of [
      ['t1', 'draft'],
      ['t2', 'draft'],
      ['t3', 'queued'],
      ['t4', 'running'],
      ['t5', 'done'],
      ['t6', 'failed'],
    ] as const) {
      seq += 1;
      insert.run(id, seq, status);
    }
    insert.finalize();
    expect(readCounts(db)).toEqual({ drafts: 2, queued: 1, running: 1 });
  });
});

describe('schema migration to version 2', () => {
  test('upgrades a stored version-1 database without losing meta data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ffbeacon-migrate-'));
    cleanups.push(() =>
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    );
    const file = join(dir, 'old.db');

    const legacy = new Database(file, { create: true });
    legacy.exec(`
      CREATE TABLE meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        seq INTEGER NOT NULL DEFAULT 0,
        schema_version INTEGER NOT NULL,
        params_contract INTEGER NOT NULL
      );
    `);
    legacy.run('INSERT INTO meta (id, seq, schema_version, params_contract) VALUES (1, 7, 1, 1)');
    legacy.close();

    const db = openDatabase(file);
    cleanups.push(() => db.close());

    // The migration also moves meta.params_contract to the current contract.
    expect(readMeta(db)).toEqual({
      seq: 7,
      schema_version: DB_SCHEMA_VERSION,
      params_contract: PARAMS_CONTRACT,
    });
    expect(DB_SCHEMA_VERSION).toBe(5);

    const tables = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all()
      .map((row) => row.name);
    expect(tables).toContain('media');
    expect(tables).toContain('tasks');

    const indexes = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((row) => row.name);
    for (const index of [
      'idx_tasks_seq',
      'idx_tasks_status',
      'idx_tasks_group',
      'idx_tasks_kind',
      'idx_media_seq',
    ]) {
      expect(indexes).toContain(index);
    }

    // A new write continues from the preserved sequence.
    expect(withWriteTx(db, (seq) => seq)).toBe(8);
  });

  test('refuses a database written by a newer schema instead of downgrading it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ffbeacon-newer-'));
    cleanups.push(() =>
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
    );
    const file = join(dir, 'newer.db');

    const newer = new Database(file, { create: true });
    newer.exec(`
      CREATE TABLE meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        seq INTEGER NOT NULL DEFAULT 0,
        schema_version INTEGER NOT NULL,
        params_contract INTEGER NOT NULL
      );
    `);
    newer.run('INSERT INTO meta (id, seq, schema_version, params_contract) VALUES (1, 3, 99, 9)');
    newer.close();

    expect(() => openDatabase(file)).toThrow(/newer than this build supports/);

    const unchanged = new Database(file, { create: false, readonly: true });
    cleanups.push(() => unchanged.close());
    expect(readMeta(unchanged)).toEqual({ seq: 3, schema_version: 99, params_contract: 9 });
  });

  test('re-opening a migrated database is idempotent', () => {
    const { db, dir } = tempDb();
    withWriteTx(db, (seq) => seq);
    db.close();

    const reopened = openDatabase(join(dir, 'test.db'));
    cleanups.push(() => reopened.close());
    expect(readMeta(reopened).seq).toBe(1);
    expect(readMeta(reopened).schema_version).toBe(DB_SCHEMA_VERSION);
  });
});
