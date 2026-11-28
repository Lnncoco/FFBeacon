import type { Database } from 'bun:sqlite';
import { basename } from 'node:path';
import {
  deriveTaskState,
  type ErrorCode,
  type ErrorInfo,
  errorCodeSchema,
  errorInfoSchema,
  type TaskBuild,
  type TaskCompiled,
  type TaskDetail,
  type TaskKind,
  type TaskMetrics,
  type TaskPhase,
  type TaskStatus,
  type TaskSummary,
  taskBuildSchema,
  taskCompiledSchema,
  taskKindSchema,
  taskMetricsSchema,
  taskPhaseSchema,
  taskStatusSchema,
  warningSchema,
} from '@ffbeacon/contract';
import { withWriteTx } from '../db';
import { type MediaRow, mediaFactsOf } from './media';

export interface TaskRow {
  id: string;
  seq: number;
  kind: string;
  status: string;
  group_id: string | null;
  media_id: string | null;
  preset_id: string | null;
  preset_name: string | null;
  source_path_snapshot: string | null;
  output_path: string | null;
  overwrite: number;
  params_json: string | null;
  params_hash: string | null;
  params_contract: number | null;
  compile_meta_json: string | null;
  argv_json: string | null;
  derived_from_task_id: string | null;
  output_bytes: number | null;
  progress: number | null;
  phase: string | null;
  speed: number | null;
  eta_seconds: number | null;
  metrics_json: string | null;
  error_code: string | null;
  error_json: string | null;
  warnings_json: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  confirmed_at: string | null;
  log_path: string | null;
  created_by: string | null;
  attempt: number;
  run_meta_json: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface TaskListFilter {
  group?: string;
  ids?: string[];
  kind?: TaskKind;
  since?: number;
  limit: number;
}

export interface TaskListResult {
  rows: TaskRow[];
  nextSeq: number;
  hasMore: boolean;
}

/**
 * Rows ordered by `seq` ascending within the page. One extra row is fetched to
 * answer `has_more` without a second query.
 *
 * With `since` this is forward pagination (`seq > since`): `next_seq` is the
 * last seq of the page and `has_more` means newer rows are waiting.
 *
 * Without `since` the page is the newest `limit` rows (still ascending inside
 * the page), because the UI treats the first page as full state: returning the
 * oldest rows would hide every task past `limit` forever. `next_seq` is then
 * the max seq of the page and `has_more` means older rows exist.
 */
export function listTasks(db: Database, filter: TaskListFilter): TaskListResult {
  const where: string[] = [];
  const params: Array<string | number> = [];

  const since = filter.since;
  if (since !== undefined) {
    where.push('seq > ?');
    params.push(since);
  }
  if (filter.group !== undefined) {
    where.push('group_id = ?');
    params.push(filter.group);
  }
  if (filter.kind !== undefined) {
    where.push('kind = ?');
    params.push(filter.kind);
  }
  if (filter.ids !== undefined) {
    if (filter.ids.length === 0) {
      return { rows: [], nextSeq: since ?? 0, hasMore: false };
    }
    where.push(`id IN (${filter.ids.map(() => '?').join(', ')})`);
    params.push(...filter.ids);
  }

  const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  if (since === undefined) {
    const newest = db
      .query<TaskRow, Array<string | number>>(
        `SELECT * FROM tasks ${clause} ORDER BY seq DESC, id DESC LIMIT ?`,
      )
      .all(...params, filter.limit + 1);
    const olderRowsExist = newest.length > filter.limit;
    const page = (olderRowsExist ? newest.slice(0, filter.limit) : newest).reverse();
    const last = page.at(-1);
    return { rows: page, nextSeq: last ? last.seq : 0, hasMore: olderRowsExist };
  }

  const rows = db
    .query<TaskRow, Array<string | number>>(
      `SELECT * FROM tasks ${clause} ORDER BY seq ASC, id ASC LIMIT ?`,
    )
    .all(...params, filter.limit + 1);

  const hasMore = rows.length > filter.limit;
  const page = hasMore ? rows.slice(0, filter.limit) : rows;
  const last = page.at(-1);
  return {
    rows: page,
    nextSeq: last ? last.seq : since,
    hasMore,
  };
}

export function getTaskById(db: Database, id: string): TaskRow | null {
  return db.query<TaskRow, [string]>('SELECT * FROM tasks WHERE id = ?').get(id) ?? null;
}

/**
 * Newest `limit` rows in storage order. Used for the SSE snapshot: when the
 * stored rows exceed one replay, the UI is better served by current tasks than
 * by the oldest page it would otherwise receive.
 */
export function listRecentTasks(db: Database, limit: number): TaskRow[] {
  const rows = db
    .query<TaskRow, [number]>('SELECT * FROM tasks ORDER BY seq DESC, id DESC LIMIT ?')
    .all(limit);
  return rows.reverse();
}

/**
 * Builds the compact list shape. Deliberately no paths, parameters or log
 * paths; full details live in `TaskDetail`.
 */
export function toTaskSummary(row: TaskRow): TaskSummary {
  const status = parseStatus(row.status);
  const ssim = parseJsonObject(row.metrics_json)?.ssim;
  return {
    id: row.id,
    seq: row.seq,
    kind: parseKind(row.kind),
    status,
    attempt: row.attempt > 0 ? row.attempt : 1,
    ...deriveTaskState(status),
    group_id: row.group_id,
    source_name: nameOf(row.source_path_snapshot),
    output_name: nameOf(row.output_path),
    progress: numberOrNull(row.progress),
    phase: parsePhase(row.phase),
    speed: numberOrNull(row.speed),
    eta_seconds: numberOrNull(row.eta_seconds),
    output_bytes: numberOrNull(row.output_bytes),
    ssim: numberOrNull(ssim),
    error_code: parseErrorCode(row.error_code),
    created_by: row.created_by?.trim() || 'cli',
    created_at: row.created_at,
    finished_at: row.finished_at,
  };
}

/**
 * Builds the full `show` shape. Empty values are explicit nulls/empty arrays,
 * never missing keys, so an agent can rely on the shape from day one.
 */
export function toTaskDetail(row: TaskRow, mediaRow: MediaRow | null): TaskDetail {
  const facts = mediaFactsOf(mediaRow);
  const media =
    mediaRow && facts
      ? {
          media_id: mediaRow.id,
          path: mediaRow.path,
          fingerprint_sha256: mediaRow.fingerprint_sha256,
          facts,
        }
      : null;
  return {
    summary: toTaskSummary(row),
    media,
    params: parseJsonObject(row.params_json),
    params_hash: row.params_hash,
    params_contract: row.params_contract,
    build: {
      created: parseBuild(row.compile_meta_json),
      runner: parseBuild(row.run_meta_json),
    },
    compiled: parseCompiled(row.compile_meta_json),
    argv: parseStringArray(row.argv_json),
    metrics: parseMetrics(row.metrics_json),
    warnings: parseWarnings(row.warnings_json),
    error: parseErrorInfo(row.error_json),
    review: {
      note: row.review_note,
      reviewed_at: row.reviewed_at,
      confirmed_at: row.confirmed_at,
    },
    log_tail: [],
    log_path: row.log_path,
    source_path: row.source_path_snapshot ?? media?.path ?? null,
    output_path: row.output_path,
    overwrite: row.overwrite === 1,
    derived_from_task_id: row.derived_from_task_id,
  };
}

function parseKind(value: string): TaskKind {
  const parsed = taskKindSchema.safeParse(value);
  return parsed.success ? parsed.data : 'trial';
}

function parseStatus(value: string): TaskStatus {
  const parsed = taskStatusSchema.safeParse(value);
  return parsed.success ? parsed.data : 'failed';
}

function parsePhase(value: string | null): TaskPhase | null {
  if (value === null) {
    return null;
  }
  const parsed = taskPhaseSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseErrorCode(value: string | null): ErrorCode | null {
  if (value === null) {
    return null;
  }
  const parsed = errorCodeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseJsonObject(text: string | null): Record<string, unknown> | null {
  if (!text) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * `compile_meta_json` is stored as `{compiled, compiler_version, ffmpeg_path,
 * ...}` (interface.md §3); `show.compiled` is the flattened view. A row that
 * already stores the flat shape is accepted unchanged.
 */
function parseCompiled(text: string | null): TaskCompiled | null {
  const meta = parseJsonObject(text);
  if (!meta) {
    return null;
  }
  const inner = meta.compiled;
  const candidate =
    typeof inner === 'object' && inner !== null && !Array.isArray(inner)
      ? {
          ...(inner as Record<string, unknown>),
          compiler_version:
            (inner as Record<string, unknown>).compiler_version ?? meta.compiler_version,
          ffmpeg_path: (inner as Record<string, unknown>).ffmpeg_path ?? meta.ffmpeg_path,
          ffmpeg_version: (inner as Record<string, unknown>).ffmpeg_version ?? meta.ffmpeg_version,
          capability_digest:
            (inner as Record<string, unknown>).capability_digest ?? meta.capability_digest,
        }
      : meta;
  const parsed = taskCompiledSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/** `build` is stored next to the compiled plan and in `run_meta_json`. */
function parseBuild(text: string | null): TaskBuild | null {
  const meta = parseJsonObject(text);
  const build = meta?.build;
  if (typeof build !== 'object' || build === null || Array.isArray(build)) {
    return null;
  }
  const parsed = taskBuildSchema.safeParse(build);
  return parsed.success ? parsed.data : null;
}

function parseMetrics(text: string | null): TaskMetrics | null {
  const value = parseJsonObject(text);
  if (!value) {
    return null;
  }
  const parsed = taskMetricsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseWarnings(text: string | null): TaskDetail['warnings'] {
  if (!text) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) {
      return [];
    }
    return value.flatMap((item) => {
      const parsed = warningSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}

function parseErrorInfo(text: string | null): TaskDetail['error'] {
  const value = parseJsonObject(text);
  if (!value) {
    return null;
  }
  const parsed = errorInfoSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseStringArray(text: string | null): string[] {
  if (!text) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function nameOf(path: string | null): string | null {
  if (!path) {
    return null;
  }
  const name = basename(path);
  return name === '' ? null : name;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Writes. Every mutation allocates a fresh global seq inside the same
// transaction; a CAS that matches no row rolls back so seq has no gaps.
// ---------------------------------------------------------------------------

export interface TrialTaskInsert {
  id: string;
  group_id: string;
  media_id: string;
  preset_id: string | null;
  preset_name: string | null;
  source_path_snapshot: string;
  output_path: string;
  params_json: string;
  params_hash: string;
  params_contract: number;
  compile_meta_json: string;
  argv_json: string;
  warnings_json: string;
  log_path: string;
  created_by: string;
  created_at: string;
}

/** A trial is inserted straight as `queued` (interface.md §2). */
export function insertTrialTask(db: Database, seq: number, value: TrialTaskInsert): TaskRow {
  db.run(
    `INSERT INTO tasks (
       id, seq, kind, status, group_id, media_id, preset_id, preset_name,
       source_path_snapshot, output_path, overwrite, params_json, params_hash,
       params_contract, compile_meta_json, argv_json, warnings_json, log_path,
       created_by, created_at
     ) VALUES (?, ?, 'trial', 'queued', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      value.id,
      seq,
      value.group_id,
      value.media_id,
      value.preset_id,
      value.preset_name,
      value.source_path_snapshot,
      value.output_path,
      value.params_json,
      value.params_hash,
      value.params_contract,
      value.compile_meta_json,
      value.argv_json,
      value.warnings_json,
      value.log_path,
      value.created_by,
      value.created_at,
    ],
  );
  return getTaskById(db, value.id) as TaskRow;
}

export function getOldestTaskSeq(db: Database): number | null {
  const row = db.query<{ seq: number | null }, []>('SELECT MIN(seq) AS seq FROM tasks').get();
  return row?.seq ?? null;
}

/** What the temp-artifact cleanup needs to know about each task row. */
export interface TaskArtifactRow {
  id: string;
  seq: number;
  kind: string;
  status: string;
  group_id: string | null;
  output_path: string | null;
  created_at: string;
  finished_at: string | null;
  /** 1 when a draft/queued/running render still points at this task. */
  pinned: number;
}

export function listTaskArtifactRows(db: Database): TaskArtifactRow[] {
  return db
    .query<TaskArtifactRow, []>(
      `SELECT t.id, t.seq, t.kind, t.status, t.group_id, t.output_path, t.created_at,
              t.finished_at,
              EXISTS (
                SELECT 1 FROM tasks r
                WHERE r.derived_from_task_id = t.id
                  AND r.status IN ('draft', 'queued', 'running')
              ) AS pinned
       FROM tasks t
       ORDER BY t.seq ASC, t.id ASC`,
    )
    .all();
}

/**
 * Temporary space already promised to queued trials. The source size is the
 * same conservative estimate the per-enqueue check uses; rows that have not
 * started yet have no output file to count in `data/tmp`.
 */
export function queuedTrialReserveBytes(db: Database): number {
  const row = db
    .query<{ bytes: number | null }, []>(
      `SELECT COALESCE(SUM(m.size), 0) AS bytes
       FROM tasks t
       JOIN media m ON m.id = t.media_id
       WHERE t.kind = 'trial' AND t.status = 'queued'`,
    )
    .get();
  return Math.max(0, row?.bytes ?? 0);
}

export interface ReuseMeasureContext {
  version: number;
  sample_ranges: Array<{ start_ms: number; end_ms: number | null }>;
  reference_chain: string;
}

export interface ReuseQuery {
  fingerprint: string;
  params_hash: string;
  params_contract: number;
  ffmpeg_version: string | null;
  capability_digest: string | null;
  measure_ctx: ReuseMeasureContext;
}

/**
 * Dedupe key (interface.md §3): fingerprint + params_hash + params_contract +
 * ffmpeg build + capability digest + measure_ctx, and only rows that are `done`
 * with a finite SSIM or PSNR. A row whose measurement failed has null metrics
 * and is never offered as a reuse.
 */
export function findReusableTrial(db: Database, query: ReuseQuery): TaskRow | null {
  const candidates = db
    .query<TaskRow, [string, number, string]>(
      `SELECT t.* FROM tasks t
       JOIN media m ON m.id = t.media_id
       WHERE t.kind = 'trial'
         AND t.status = 'done'
         AND t.params_hash = ?
         AND t.params_contract = ?
         AND m.fingerprint_sha256 = ?
         AND t.metrics_json IS NOT NULL
       ORDER BY t.seq DESC
       LIMIT 25`,
    )
    .all(query.params_hash, query.params_contract, query.fingerprint);
  for (const row of candidates) {
    const metrics = parseJsonObject(row.metrics_json);
    const measured = metrics && (hasMeasured(metrics.ssim) || hasMeasured(metrics.psnr));
    if (!measured) {
      continue;
    }
    const reference = objectValue(metrics.reference);
    if (!sameMeasureContext(reference?.measure_ctx, query.measure_ctx)) {
      continue;
    }
    const meta = parseJsonObject(row.compile_meta_json);
    const ffmpegVersion = typeof meta?.ffmpeg_version === 'string' ? meta.ffmpeg_version : null;
    const digest = typeof meta?.capability_digest === 'string' ? meta.capability_digest : null;
    if (ffmpegVersion !== query.ffmpeg_version || digest !== query.capability_digest) {
      continue;
    }
    return row;
  }
  return null;
}

function sameMeasureContext(value: unknown, expected: ReuseMeasureContext): boolean {
  const ctx = objectValue(value);
  if (
    !ctx ||
    ctx.version !== expected.version ||
    ctx.reference_chain !== expected.reference_chain
  ) {
    return false;
  }
  const ranges = ctx.sample_ranges;
  if (!Array.isArray(ranges) || ranges.length !== expected.sample_ranges.length) {
    return false;
  }
  return expected.sample_ranges.every((range, index) => {
    const item = objectValue(ranges[index]);
    return item !== null && item.start_ms === range.start_ms && item.end_ms === range.end_ms;
  });
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function listRunningTasks(db: Database): TaskRow[] {
  return db
    .query<TaskRow, []>("SELECT * FROM tasks WHERE status = 'running' ORDER BY seq ASC")
    .all();
}

/** Oldest queued row of one kind; the two queues dequeue independently. */
export function nextQueuedTask(db: Database, kind: TaskKind): TaskRow | null {
  return (
    db
      .query<TaskRow, [string]>(
        "SELECT * FROM tasks WHERE kind = ? AND status = 'queued' ORDER BY seq ASC LIMIT 1",
      )
      .get(kind) ?? null
  );
}

export interface RenderTaskInsert {
  id: string;
  group_id: string;
  media_id: string;
  source_path_snapshot: string;
  output_path: string;
  overwrite: boolean;
  params_json: string;
  params_hash: string;
  params_contract: number;
  compile_meta_json: string;
  argv_json: string;
  warnings_json: string;
  derived_from_task_id: string | null;
  log_path: string;
  created_by: string;
  created_at: string;
}

/** A render is inserted as `draft`: only a human confirm makes it runnable. */
export function insertRenderTask(db: Database, seq: number, value: RenderTaskInsert): TaskRow {
  db.run(
    `INSERT INTO tasks (
       id, seq, kind, status, group_id, media_id, source_path_snapshot, output_path,
       overwrite, params_json, params_hash, params_contract, compile_meta_json,
       argv_json, warnings_json, derived_from_task_id, log_path, created_by, created_at
     ) VALUES (?, ?, 'render', 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      value.id,
      seq,
      value.group_id,
      value.media_id,
      value.source_path_snapshot,
      value.output_path,
      value.overwrite ? 1 : 0,
      value.params_json,
      value.params_hash,
      value.params_contract,
      value.compile_meta_json,
      value.argv_json,
      value.warnings_json,
      value.derived_from_task_id,
      value.log_path,
      value.created_by,
      value.created_at,
    ],
  );
  return getTaskById(db, value.id) as TaskRow;
}

export interface DraftConfirmWrite {
  params_hash: string;
  params_contract: number;
  output_path: string;
  overwrite: boolean;
  argv_json: string;
  compile_meta_json: string;
  nowIso: string;
}

/**
 * draft -> queued, guarded by the hash/contract the reviewer saw. A miss means
 * someone else consumed the draft or the values changed under the reviewer.
 */
export function confirmDraftTask(
  db: Database,
  id: string,
  value: DraftConfirmWrite,
): TaskRow | null {
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<
          { changes: number },
          [number, string, number, string, string, string, string, string, number]
        >(
          `UPDATE tasks SET
           seq = ?, status = 'queued', output_path = ?, overwrite = ?, argv_json = ?,
           compile_meta_json = ?, confirmed_at = ?, error_code = NULL, error_json = NULL
         WHERE id = ? AND status = 'draft' AND params_hash = ? AND params_contract = ?`,
        )
        .run(
          seq,
          value.output_path,
          value.overwrite ? 1 : 0,
          value.argv_json,
          value.compile_meta_json,
          value.nowIso,
          id,
          value.params_hash,
          value.params_contract,
        ).changes,
  );
}

/** draft -> rejected; the note is required by the route before this is called. */
export function rejectDraftTask(
  db: Database,
  id: string,
  value: { note: string; nowIso: string },
): TaskRow | null {
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<{ changes: number }, [number, string, string, string, string]>(
          `UPDATE tasks SET
           seq = ?, status = 'rejected', review_note = ?, reviewed_at = ?, finished_at = ?,
           phase = NULL, speed = NULL, eta_seconds = NULL
         WHERE id = ? AND status = 'draft'`,
        )
        .run(seq, value.note, value.nowIso, value.nowIso, id).changes,
  );
}

export function markTaskRunning(
  db: Database,
  id: string,
  nowIso: string,
  runMetaJson: string | null = null,
): TaskRow | null {
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<{ changes: number }, [number, string | null, string, string]>(
          `UPDATE tasks SET
           seq = ?, status = 'running', phase = 'encoding', run_meta_json = COALESCE(?, run_meta_json),
           started_at = COALESCE(started_at, ?), error_code = NULL, error_json = NULL
         WHERE id = ? AND status = 'queued'`,
        )
        .run(seq, runMetaJson, nowIso, id).changes,
  );
}

export interface ProgressWrite {
  progress: number | null;
  speed: number | null;
  eta_seconds: number | null;
  phase?: TaskPhase | null;
}

export function updateTaskProgress(db: Database, id: string, value: ProgressWrite): TaskRow | null {
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<
          { changes: number },
          [number, number | null, number | null, number | null, string | null, string]
        >(
          `UPDATE tasks SET seq = ?, progress = ?, speed = ?, eta_seconds = ?,
           phase = COALESCE(?, phase)
         WHERE id = ? AND status = 'running'`,
        )
        .run(seq, value.progress, value.speed, value.eta_seconds, value.phase ?? null, id).changes,
  );
}

/**
 * Moves only the phase while the encoder still owns the row, and only forward
 * from an expected phase. A late `progress=end` line can arrive after
 * `finalizing`/`verifying` was written; without `from` that would move the
 * row back to `muxing`.
 */
export function updateTaskPhase(
  db: Database,
  id: string,
  phase: TaskPhase,
  from: TaskPhase[],
): TaskRow | null {
  const allowed = from.length > 0 ? ` OR phase IN (${from.map(() => '?').join(', ')})` : '';
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<{ changes: number }, [number, string, string, ...string[]]>(
          `UPDATE tasks SET seq = ?, phase = ?
           WHERE id = ? AND status = 'running' AND (phase IS NULL${allowed})`,
        )
        .run(seq, phase, id, ...from).changes,
  );
}

export function finishTaskDone(
  db: Database,
  id: string,
  value: { output_bytes: number | null; metrics_json?: string | null; nowIso: string },
): TaskRow | null {
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<{ changes: number }, [number, number | null, string | null, string, string]>(
          `UPDATE tasks SET
           seq = ?, status = 'done', progress = 1, speed = NULL, eta_seconds = NULL,
           phase = NULL, output_bytes = ?, metrics_json = COALESCE(?, metrics_json),
           finished_at = ?
         WHERE id = ? AND status = 'running'`,
        )
        .run(seq, value.output_bytes, value.metrics_json ?? null, value.nowIso, id).changes,
  );
}

export function failTask(
  db: Database,
  id: string,
  value: { error: ErrorInfo; nowIso: string },
): TaskRow | null {
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<{ changes: number }, [number, string, string, string, string]>(
          `UPDATE tasks SET
           seq = ?, status = 'failed', error_code = ?, error_json = ?, finished_at = ?,
           phase = NULL, speed = NULL, eta_seconds = NULL
         WHERE id = ? AND status = 'running'`,
        )
        .run(seq, value.error.code, JSON.stringify(value.error), value.nowIso, id).changes,
  );
}

/** draft/queued/running -> canceled, one CAS for every allowed source state. */
export function cancelTaskRow(db: Database, id: string, nowIso: string): TaskRow | null {
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<{ changes: number }, [number, string, string]>(
          `UPDATE tasks SET
           seq = ?, status = 'canceled', phase = NULL, speed = NULL, eta_seconds = NULL,
           finished_at = ?
         WHERE id = ? AND status IN ('draft', 'queued', 'running')`,
        )
        .run(seq, nowIso, id).changes,
  );
}

/**
 * running -> queued for a boot retry. The partial output is not touched here:
 * the next attempt overwrites it, and a trial partial is swept by retention.
 * `warnings_json` keeps the reason the first attempt ended, so the retry does
 * not erase the evidence that the server restarted.
 */
export function requeueInterruptedTask(
  db: Database,
  id: string,
  value: { nowIso: string; maxAttempts: number; warningsJson: string },
): TaskRow | null {
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<{ changes: number }, [number, string, string, number]>(
          `UPDATE tasks SET
           seq = ?, status = 'queued', progress = NULL, phase = NULL, speed = NULL,
           eta_seconds = NULL, error_code = NULL, error_json = NULL, finished_at = NULL,
           warnings_json = ?, attempt = attempt + 1
         WHERE id = ? AND status = 'running' AND attempt < ?`,
        )
        .run(seq, value.warningsJson, id, value.maxAttempts).changes,
  );
}

export function recoverTaskInterrupted(
  db: Database,
  id: string,
  value: { error: ErrorInfo; nowIso: string },
): TaskRow | null {
  return casWrite(
    db,
    id,
    (seq) =>
      db
        .query<{ changes: number }, [number, string, string, string, string]>(
          `UPDATE tasks SET
           seq = ?, status = 'failed', error_code = ?, error_json = ?, finished_at = ?,
           phase = NULL, speed = NULL, eta_seconds = NULL
         WHERE id = ? AND status = 'running'`,
        )
        .run(seq, value.error.code, JSON.stringify(value.error), value.nowIso, id).changes,
  );
}

const NO_CHANGE = Symbol('task-cas-no-row');

function casWrite(db: Database, id: string, apply: (seq: number) => number): TaskRow | null {
  let row: TaskRow | null = null;
  try {
    withWriteTx(db, (seq) => {
      if (apply(seq) !== 1) {
        throw NO_CHANGE;
      }
      row = getTaskById(db, id);
    });
  } catch (error) {
    if (error === NO_CHANGE) {
      return null;
    }
    throw error;
  }
  return row;
}

function hasMeasured(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}
