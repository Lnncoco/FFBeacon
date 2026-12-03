import type { Database } from 'bun:sqlite';
import type { Dirent } from 'node:fs';
import { readdirSync, rmSync, statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { TmpCleanupMode } from '@ffbeacon/contract';
import { dataPaths } from '../../infra/paths';
import { listTaskArtifactRows } from '../repo/tasks';

/** Done trial artifacts younger than this stay available for review. */
export const TRIAL_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Raw `run` tool logs are not tied to a task row; keep a week for postmortems. */
export const RAW_LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const LIVE_STATUSES = new Set(['queued', 'running']);

export interface TrialCleanupOptions {
  mode?: TmpCleanupMode;
  now?: number;
  retentionMs?: number;
}

export interface TrialCleanupResult {
  mode: TmpCleanupMode;
  removed_files: number;
  freed_bytes: number;
  kept_files: number;
}

/**
 * Trial artifact retention (interface.md §5.5): keep the newest `done` per
 * group, keep recent done outputs so one batch can still be compared, and keep
 * anything a live render draft was derived from. Failed/canceled partials and
 * orphan files are removed. `mode=all` drops the retention grace as well,
 * which is the manual escape when the temp limit is reached; live outputs and
 * pinned artifacts survive either mode.
 */
export function cleanupTrialTemp(
  db: Database,
  dataDir: string,
  options: TrialCleanupOptions = {},
): TrialCleanupResult {
  const mode = options.mode ?? 'retention';
  const now = options.now ?? Date.now();
  const retentionMs = options.retentionMs ?? TRIAL_RETENTION_MS;
  const result: TrialCleanupResult = {
    mode,
    removed_files: 0,
    freed_bytes: 0,
    kept_files: 0,
  };

  const dir = join(dataPaths(dataDir).tmpDir, 'trials');
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return result;
  }

  const artifactRows = listTaskArtifactRows(db);
  const rows = new Map(artifactRows.map((row) => [row.id, row]));
  const latestDoneByGroup = new Map<string, string>();
  for (const row of artifactRows) {
    // Rows arrive in seq order, so the last write per group is the newest one.
    if (row.kind === 'trial' && row.status === 'done') {
      latestDoneByGroup.set(row.group_id ?? row.id, row.id);
    }
  }

  for (const entry of entries) {
    const path = join(dir, entry);
    const size = fileBytes(path);
    if (size === null) {
      continue;
    }
    const dot = entry.indexOf('.');
    const id = dot > 0 ? entry.slice(0, dot) : entry;
    const row = rows.get(id);

    if (shouldKeep(row, id, mode, now, retentionMs, latestDoneByGroup)) {
      result.kept_files += 1;
      continue;
    }
    try {
      rmSync(path, { force: true });
      result.removed_files += 1;
      result.freed_bytes += size;
    } catch {
      // A file still held open by a killed process is retried next sweep.
      result.kept_files += 1;
    }
  }

  // Logs follow the artifact they explain, so `data/logs` does not grow
  // forever: trial logs live as long as their retention window, render logs
  // are never touched here, and raw tool logs expire on their own clock.
  sweepLogs(dataDir, mode, now, retentionMs, rows, latestDoneByGroup, result);
  return result;
}

/** Temporary usage and the ceiling the next trial is checked against. */
export function trialTempUsage(
  dataDir: string,
  maxTempBytes: number,
  freeBytesOverride?: number,
): { used_bytes: number; limit_bytes: number } {
  const used = directoryBytes(dataPaths(dataDir).tmpDir);
  const free = freeBytesOverride ?? availableBytes(dataDir);
  const limit = free === null ? maxTempBytes : Math.min(maxTempBytes, Math.floor(free * 0.1));
  return { used_bytes: used, limit_bytes: limit };
}

export function directoryBytes(root: string): number {
  let total = 0;
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.isFile()) {
        try {
          total += statSync(path).size;
        } catch {
          // A file removed mid-scan does not change the decision.
        }
      }
    }
  };
  walk(root);
  return total;
}

export function availableBytes(dir: string): number | null {
  try {
    const stats = statfsSync(dir);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

function shouldKeep(
  row: ReturnType<typeof listTaskArtifactRows>[number] | undefined,
  id: string,
  mode: TmpCleanupMode,
  now: number,
  retentionMs: number,
  latestDoneByGroup: Map<string, string>,
): boolean {
  if (!row) {
    return false;
  }
  // Render outputs are deliverables even when a user pointed one at tmp/trials.
  if (row.kind !== 'trial') {
    return true;
  }
  if (row.pinned === 1) {
    return true;
  }
  if (LIVE_STATUSES.has(row.status)) {
    return true;
  }
  if (row.status !== 'done') {
    return false;
  }
  if (mode === 'all') {
    return false;
  }
  if (latestDoneByGroup.get(row.group_id ?? id) === id) {
    return true;
  }
  return now - timestampOf(row) <= retentionMs;
}

function sweepLogs(
  dataDir: string,
  mode: TmpCleanupMode,
  now: number,
  retentionMs: number,
  rows: Map<string, ReturnType<typeof listTaskArtifactRows>[number]>,
  latestDoneByGroup: Map<string, string>,
  result: TrialCleanupResult,
): void {
  const logsDir = dataPaths(dataDir).logsDir;
  let entries: Dirent[];
  try {
    entries = readdirSync(logsDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(logsDir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'raw') {
        sweepRawLogs(path, mode, now, result);
      }
      continue;
    }
    const size = fileBytes(path);
    if (size === null) {
      continue;
    }
    if (!entry.name.endsWith('.log')) {
      continue;
    }
    const id = entry.name.slice(0, -'.log'.length);
    const row = rows.get(id);
    const keep = row
      ? logShouldKeep(row, mode, now, retentionMs, latestDoneByGroup)
      : ageOf(path, now) <= retentionMs;
    if (keep) {
      continue;
    }
    try {
      rmSync(path, { force: true });
      result.removed_files += 1;
      result.freed_bytes += size;
    } catch {
      result.kept_files += 1;
    }
  }
}

/** Trial logs expire with their artifact; renders keep theirs until removed. */
function logShouldKeep(
  row: ReturnType<typeof listTaskArtifactRows>[number],
  mode: TmpCleanupMode,
  now: number,
  retentionMs: number,
  latestDoneByGroup: Map<string, string>,
): boolean {
  if (row.kind !== 'trial') {
    return true;
  }
  if (row.pinned === 1 || LIVE_STATUSES.has(row.status)) {
    return true;
  }
  if (mode === 'all') {
    return false;
  }
  if (row.status === 'done' && latestDoneByGroup.get(row.group_id ?? row.id) === row.id) {
    return true;
  }
  return now - timestampOf(row) <= retentionMs;
}

function sweepRawLogs(
  rawDir: string,
  mode: TmpCleanupMode,
  now: number,
  result: TrialCleanupResult,
): void {
  let entries: string[];
  try {
    entries = readdirSync(rawDir);
  } catch {
    return;
  }
  for (const name of entries) {
    const path = join(rawDir, name);
    const size = fileBytes(path);
    if (size === null) {
      continue;
    }
    if (mode !== 'all' && ageOf(path, now) <= RAW_LOG_RETENTION_MS) {
      continue;
    }
    try {
      rmSync(path, { force: true });
      result.removed_files += 1;
      result.freed_bytes += size;
    } catch {
      result.kept_files += 1;
    }
  }
}

function ageOf(path: string, now: number): number {
  try {
    return Math.max(0, now - statSync(path).mtimeMs);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function timestampOf(row: { finished_at: string | null; created_at: string }): number {
  const value = row.finished_at ?? row.created_at;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function fileBytes(path: string): number | null {
  try {
    const stats = statSync(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}
