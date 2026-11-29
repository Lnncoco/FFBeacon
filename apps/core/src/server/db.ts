import { Database } from 'bun:sqlite';
import {
  BUILTIN_PRESETS,
  DB_SCHEMA_VERSION,
  PARAMS_CONTRACT,
  type TaskCounts,
} from '@ffbeacon/contract';

export type { Database };

export interface MetaRow {
  seq: number;
  schema_version: number;
  params_contract: number;
}

/**
 * Opens the single SQLite file and enables WAL. `bun:sqlite` is synchronous;
 * Phase 0 keeps one connection owned by the server process.
 */
export function openDatabase(filePath: string): Database {
  const db = new Database(filePath, { create: true });
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  try {
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export function migrate(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      seq INTEGER NOT NULL DEFAULT 0,
      schema_version INTEGER NOT NULL,
      params_contract INTEGER NOT NULL
    );
  `);
  // A newer build may have added columns or changed semantics this build does
  // not know. Refuse to run instead of silently downgrading the version.
  const stored = db
    .query<{ schema_version: number }, []>('SELECT schema_version FROM meta WHERE id = 1')
    .get();
  if (stored && stored.schema_version > DB_SCHEMA_VERSION) {
    throw new Error(
      `database schema ${stored.schema_version} is newer than this build supports (${DB_SCHEMA_VERSION}); use the newer FFBeacon build or a fresh data directory`,
    );
  }

  // Existing data is preserved: the row is updated in place, never replaced.
  db.run(
    `INSERT INTO meta (id, seq, schema_version, params_contract)
     VALUES (1, 0, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       schema_version = excluded.schema_version,
       params_contract = excluded.params_contract`,
    [DB_SCHEMA_VERSION, PARAMS_CONTRACT],
  );

  db.exec(`
    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      -- v5 (docs/spec.md §3.10): output artifacts land here with kind='output'.
      kind TEXT NOT NULL DEFAULT 'source',
      path TEXT NOT NULL,
      real_path TEXT NOT NULL,
      size INTEGER NOT NULL,
      mtime_ms INTEGER NOT NULL,
      fingerprint_sha256 TEXT,
      facts_json TEXT NOT NULL,
      probed_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      group_id TEXT,
      media_id TEXT,
      preset_id TEXT,
      preset_name TEXT,
      source_path_snapshot TEXT,
      output_path TEXT,
      overwrite INTEGER NOT NULL DEFAULT 0,
      params_json TEXT,
      params_hash TEXT,
      params_contract INTEGER,
      compile_meta_json TEXT,
      argv_json TEXT NOT NULL DEFAULT '[]',
      derived_from_task_id TEXT,
      -- v5 (docs/spec.md §3.6): the source trial's hash for from-trial renders.
      derived_params_hash TEXT,
      -- v5 (docs/spec.md §3.10): media row probing the finished output.
      output_media_id TEXT,
      output_bytes INTEGER,
      progress REAL,
      phase TEXT,
      speed REAL,
      eta_seconds INTEGER,
      metrics_json TEXT,
      error_code TEXT,
      error_json TEXT,
      warnings_json TEXT NOT NULL DEFAULT '[]',
      review_note TEXT,
      reviewed_at TEXT,
      confirmed_at TEXT,
      log_path TEXT,
      created_by TEXT NOT NULL DEFAULT 'cli',
      -- v4: the build/boot identity of the runner that started this row.
      run_meta_json TEXT,
      -- v5 (docs/spec.md §6.5): manual pin keeps the artifact out of sweeps.
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_media_seq ON media (seq);
    CREATE INDEX IF NOT EXISTS idx_media_path ON media (path);
    CREATE INDEX IF NOT EXISTS idx_media_fingerprint ON media (fingerprint_sha256);
    CREATE INDEX IF NOT EXISTS idx_tasks_seq ON tasks (seq);
    CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks (status);
    CREATE INDEX IF NOT EXISTS idx_tasks_group ON tasks (group_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_kind ON tasks (kind);

    -- v3 (interface.md §3): human presets. Only reads exist in Phase 1B; the
    -- seed rows make --preset <name> usable before the UI can write any.
    CREATE TABLE IF NOT EXISTS presets (
      id TEXT PRIMARY KEY,
      seq INTEGER NOT NULL,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      params_json TEXT NOT NULL,
      builtin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_presets_name ON presets (name);
  `);

  // v4 (interface.md §3): existing rows get no run identity. The helper is
  // idempotent, so a partially applied migration heals on next boot.
  ensureColumn(db, 'tasks', 'run_meta_json', 'TEXT');
  // v5 (docs/spec.md §3.6, §3.10, §6.5).
  ensureColumn(db, 'tasks', 'derived_params_hash', 'TEXT');
  ensureColumn(db, 'tasks', 'output_media_id', 'TEXT');
  ensureColumn(db, 'tasks', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn(db, 'media', 'kind', "TEXT NOT NULL DEFAULT 'source'");

  seedPresets(db);
}

function ensureColumn(db: Database, table: string, column: string, definition: string): void {
  const columns = db
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all()
    .some((row) => row.name === column);
  if (!columns) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/**
 * Built-in presets are app-owned: every boot adds missing rows and refreshes
 * the existing ones, so a new build's preset set reaches an existing database.
 * Seeded rows carry seq 0: they are not user writes, so installing a fresh
 * database must not make `meta.seq` start at 3 or look like three events on the
 * SSE stream. A row the user turned into a custom preset is left alone.
 */
function seedPresets(db: Database): void {
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const preset of BUILTIN_PRESETS) {
      db.run(
        `INSERT INTO presets (id, seq, name, description, params_json, builtin, created_at, updated_at)
         VALUES (?, 0, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           params_json = excluded.params_json,
           updated_at = excluded.updated_at
         WHERE presets.builtin = 1`,
        [preset.id, preset.name, preset.description, JSON.stringify(preset.params), now, now],
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Keep the original failure.
    }
    throw error;
  }
}

export function readMeta(db: Database): MetaRow {
  const row = db
    .query<MetaRow, []>('SELECT seq, schema_version, params_contract FROM meta WHERE id = 1')
    .get();
  if (!row) {
    throw new Error('meta row missing after migration');
  }
  return row;
}

/**
 * Increments the global sequence. Callers must hold a write transaction; use
 * `withWriteTx` so rollbacks do not leave gaps that the UI would interpret as
 * writes.
 */
export function bumpSeq(db: Database): number {
  const row = db
    .query<{ seq: number }, []>('UPDATE meta SET seq = seq + 1 WHERE id = 1 RETURNING seq')
    .get();
  if (!row) {
    throw new Error('meta row missing while allocating seq');
  }
  return row.seq;
}

/**
 * Runs `fn` inside BEGIN IMMEDIATE with the freshly allocated seq. The seq is
 * part of the same transaction, so a thrown error rolls both back.
 */
export function withWriteTx<T>(db: Database, fn: (seq: number) => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const seq = bumpSeq(db);
    const result = fn(seq);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The transaction may already be gone; keep the original error.
    }
    throw error;
  }
}

/**
 * Counts used by `info`. The `tasks` table belongs to Phase 1; until it exists
 * the counts are deterministically zero rather than mocked.
 */
export function readCounts(db: Database): TaskCounts {
  const hasTasks = db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tasks'",
    )
    .get();
  if (!hasTasks) {
    return { drafts: 0, queued: 0, running: 0 };
  }
  const row = db
    .query<{ drafts: number; queued: number; running: number }, []>(
      `SELECT
         COALESCE(SUM(status = 'draft'), 0) AS drafts,
         COALESCE(SUM(status = 'queued'), 0) AS queued,
         COALESCE(SUM(status = 'running'), 0) AS running
       FROM tasks`,
    )
    .get();
  return row ?? { drafts: 0, queued: 0, running: 0 };
}
