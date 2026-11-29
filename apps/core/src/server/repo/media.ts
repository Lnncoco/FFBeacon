import type { Database } from 'bun:sqlite';
import { type MediaFacts, mediaFactsSchema } from '@ffbeacon/contract';

export interface MediaRow {
  id: string;
  seq: number;
  kind: string;
  path: string;
  real_path: string;
  size: number;
  mtime_ms: number;
  fingerprint_sha256: string | null;
  facts_json: string;
  probed_at: string;
  created_at: string;
}

export interface MediaWrite {
  id: string;
  /** `source` for probed inputs, `output` for finished deliverables (spec §3.10). */
  kind: string;
  path: string;
  real_path: string;
  size: number;
  mtime_ms: number;
  fingerprint_sha256: string | null;
  facts: MediaFacts;
  probed_at: string;
  created_at: string;
}

/** Cache lookup key from interface.md §3: path + size + mtime, nothing else. */
export function findMediaForCache(
  db: Database,
  path: string,
  size: number,
  mtimeMs: number,
): MediaRow | null {
  return (
    db
      .query<MediaRow, [string, number, number]>(
        `SELECT * FROM media
         WHERE lower(path) = lower(?) AND size = ? AND mtime_ms = ?
         ORDER BY seq DESC LIMIT 1`,
      )
      .get(path, size, mtimeMs) ?? null
  );
}

export function getMediaById(db: Database, id: string): MediaRow | null {
  return db.query<MediaRow, [string]>('SELECT * FROM media WHERE id = ?').get(id) ?? null;
}

/**
 * Upgrades only the digest scheme for a row whose facts still describe the
 * same bytes. Deliberately allocates no seq: this is not an observable event.
 */
export function updateMediaFingerprint(
  db: Database,
  id: string,
  fingerprintSha256: string,
  probedAt: string,
): void {
  db.run('UPDATE media SET fingerprint_sha256 = ?, probed_at = ? WHERE id = ?', [
    fingerprintSha256,
    probedAt,
    id,
  ]);
}

export function insertMedia(db: Database, seq: number, value: MediaWrite): MediaRow {
  db.run(
    `INSERT INTO media
       (id, seq, kind, path, real_path, size, mtime_ms, fingerprint_sha256, facts_json, probed_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      value.id,
      seq,
      value.kind,
      value.path,
      value.real_path,
      value.size,
      value.mtime_ms,
      value.fingerprint_sha256,
      JSON.stringify(value.facts),
      value.probed_at,
      value.created_at,
    ],
  );
  return getMediaById(db, value.id) as MediaRow;
}

/**
 * Refreshing an existing path keeps its `media_id` stable while replacing the
 * facts and allocating a fresh global `seq`.
 */
export function updateMedia(db: Database, seq: number, value: MediaWrite): MediaRow {
  db.run(
    `UPDATE media SET
       seq = ?, real_path = ?, size = ?, mtime_ms = ?, fingerprint_sha256 = ?,
       facts_json = ?, probed_at = ?
     WHERE id = ?`,
    [
      seq,
      value.real_path,
      value.size,
      value.mtime_ms,
      value.fingerprint_sha256,
      JSON.stringify(value.facts),
      value.probed_at,
      value.id,
    ],
  );
  return getMediaById(db, value.id) as MediaRow;
}

export function getMediaByPath(db: Database, path: string): MediaRow | null {
  return (
    db
      .query<MediaRow, [string]>(
        'SELECT * FROM media WHERE lower(path) = lower(?) ORDER BY seq DESC LIMIT 1',
      )
      .get(path) ?? null
  );
}

/** Facts are stored as JSON; an unreadable row is treated as missing facts. */
export function mediaFactsOf(row: MediaRow | null): MediaFacts | null {
  if (!row) {
    return null;
  }
  try {
    const parsed = mediaFactsSchema.safeParse(JSON.parse(row.facts_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
