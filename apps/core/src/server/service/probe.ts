import type { Database } from 'bun:sqlite';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { mediaFactsSchema, type ProbeData } from '@ffbeacon/contract';
import { parseProbeJson } from '@ffbeacon/ffmpeg';
import { AppError } from '../../infra/errors';
import { type ProbeRunResult, runFfprobe } from '../../infra/ffprobe-run';
import { hashFileSampled, isCurrentFingerprint } from '../../infra/hash';
import { withWriteTx } from '../db';
import {
  findMediaForCache,
  getMediaByPath,
  insertMedia,
  mediaFactsOf,
  updateMedia,
  updateMediaFingerprint,
} from '../repo/media';

export interface ProbeFileStat {
  size: number;
  mtimeMs: number;
  isFile: boolean;
  realPath: string;
}

/**
 * Everything probe needs from the outside world. Tests replace this object;
 * production uses the default implementation below.
 */
export interface ProbeIo {
  statFile(filePath: string): ProbeFileStat | null;
  hashFile(filePath: string): Promise<string>;
  runProbe(ffprobePath: string, filePath: string): Promise<ProbeRunResult>;
  now(): number;
}

export const defaultProbeIo: ProbeIo = {
  statFile(filePath) {
    try {
      const stats = statSync(filePath);
      let realPath = filePath;
      try {
        realPath = realpathSync.native(filePath);
      } catch {
        realPath = filePath;
      }
      return {
        size: stats.size,
        mtimeMs: Math.round(stats.mtimeMs),
        isFile: stats.isFile(),
        realPath,
      };
    } catch {
      return null;
    }
  },
  hashFile: hashFileSampled,
  // UNC shares pay per-read latency; give them a larger budget than local disks.
  runProbe: (ffprobePath, filePath) =>
    runFfprobe(ffprobePath, filePath, filePath.startsWith('\\\\') ? 60_000 : 20_000),
  now: () => Date.now(),
};

export interface ProbeInput {
  path: string;
  refresh: boolean;
}

/**
 * Synchronous probe: stat -> cache -> ffprobe -> fingerprint -> media upsert.
 * Never creates a task (interface.md §2) and never rejects HDR; HDR is a fact.
 */
export async function probeMedia(
  db: Database,
  input: ProbeInput,
  options: { ffprobePath: string | null; kind?: 'source' | 'output' },
  io: ProbeIo = defaultProbeIo,
): Promise<ProbeData> {
  const requested = input.path.trim();
  if (requested === '') {
    throw new AppError(
      'parameter_invalid',
      'A source path is required.',
      'Pass an absolute path to a video file.',
      { fields: [{ field: 'path', reason: 'required' }] },
    );
  }
  if (!isAbsolute(requested)) {
    // The service cwd is not the caller's cwd; resolving here would silently
    // probe a different file. The CLI resolves relative paths before sending.
    throw new AppError(
      'parameter_invalid',
      'The source path must be absolute.',
      'Pass an absolute path, or use the CLI with a path relative to your current directory.',
      { fields: [{ field: 'path', reason: 'not_absolute' }] },
    );
  }

  const absolutePath = resolve(requested);
  const stats = io.statFile(absolutePath);
  if (!stats?.isFile) {
    throw new AppError(
      'input_unreadable',
      'The source file could not be read.',
      'Check that the path exists and is a readable file, then retry. For a network share, make sure it is reachable and readable by the account running FFBeacon.',
      { reason: 'stat_failed' },
    );
  }

  if (!input.refresh) {
    const cached = findMediaForCache(db, absolutePath, stats.size, stats.mtimeMs);
    const cachedFacts = mediaFactsOf(cached);
    if (cached && cachedFacts) {
      if (isCurrentFingerprint(cached.fingerprint_sha256)) {
        return { media_id: cached.id, cached: true, facts: cachedFacts };
      }
      // Facts still describe these bytes; only the digest scheme is old.
      // Recomputing just the fingerprint avoids a second ffprobe on network
      // shares, which is the slow half of this path.
      try {
        const fingerprint = await io.hashFile(absolutePath);
        updateMediaFingerprint(db, cached.id, fingerprint, new Date(io.now()).toISOString());
        return { media_id: cached.id, cached: true, facts: cachedFacts };
      } catch {
        // Fall through to a full probe: the row stays untouched.
      }
    }
  }

  if (options.ffprobePath === null) {
    throw new AppError(
      'ffmpeg_missing',
      'ffprobe was not found, so the source cannot be probed.',
      'Install ffmpeg/ffprobe, put them under ./bin, or set ffmpeg.path in config.json.',
      {},
    );
  }

  const run = await io.runProbe(options.ffprobePath, absolutePath);
  if (!run.ok) {
    throw probeFailure(run);
  }

  const parsed = parseProbeJson(run.json);
  if (!parsed.ok) {
    throw new AppError(
      'input_unreadable',
      'ffprobe returned metadata that could not be understood.',
      'Check the file with `ffprobe` directly; the container or first stream may be damaged.',
      { reason: 'probe_output_invalid', field: parsed.error.details.field ?? null },
    );
  }

  const facts = mediaFactsSchema.parse(parsed.facts);

  let fingerprint: string;
  try {
    fingerprint = await io.hashFile(absolutePath);
  } catch {
    // Fail open: no media row is written and no previous row is reused, so the
    // caller sees an explicit error instead of a half-trusted fingerprint.
    throw new AppError(
      'input_unreadable',
      'The source file could not be fingerprinted.',
      'Check that the file is readable and not locked by another program, then retry.',
      { reason: 'hash_failed' },
    );
  }

  // The sampled fingerprint is fast, but ffprobe plus four reads still take
  // time on a network share. A file rewritten in between would otherwise store
  // a digest of bytes that size/mtime no longer describe.
  const finalStats = io.statFile(absolutePath);
  if (!finalStats?.isFile) {
    throw new AppError(
      'input_unreadable',
      'The source file disappeared while it was being probed.',
      'Check that the file is still on disk, then retry.',
      { reason: 'source_vanished' },
    );
  }
  if (finalStats.size !== stats.size || finalStats.mtimeMs !== stats.mtimeMs) {
    throw new AppError(
      'media_changed',
      'The source file changed while it was being probed.',
      'Probe it again once the copy or export has finished.',
      { reason: 'source_changed' },
    );
  }

  const nowIso = new Date(io.now()).toISOString();
  const mediaId = withWriteTx(db, (seq) => {
    const existing = getMediaByPath(db, absolutePath);
    // Same content at the same path keeps one media_id. New bytes get a new
    // row so tasks that reference the old source keep their original facts.
    // A legacy fingerprint is upgraded in place when size/mtime still describe
    // the same bytes, so old tasks keep their media_id and start deduping on
    // the current scheme.
    const sameSource =
      existing !== null &&
      (existing.fingerprint_sha256 === fingerprint ||
        (!isCurrentFingerprint(existing.fingerprint_sha256) &&
          existing.size === finalStats.size &&
          existing.mtime_ms === finalStats.mtimeMs));
    const id = sameSource ? existing.id : `m_${randomId()}`;
    const value = {
      id,
      path: absolutePath,
      real_path: finalStats.realPath,
      size: finalStats.size,
      mtime_ms: finalStats.mtimeMs,
      fingerprint_sha256: fingerprint,
      facts,
      probed_at: nowIso,
      created_at: sameSource ? existing.created_at : nowIso,
      kind: options.kind ?? 'source',
    };
    if (sameSource) {
      updateMedia(db, seq, value);
    } else {
      insertMedia(db, seq, value);
    }
    return id;
  });

  return { media_id: mediaId, cached: false, facts };
}

function probeFailure(run: ProbeRunResult): AppError {
  if (run.timedOut) {
    return new AppError(
      'input_unreadable',
      'ffprobe timed out before it could read the source file.',
      'Network shares and very large files can exceed the probe budget; retry, or copy the file locally first.',
      { reason: 'probe_timeout', exit_code: run.exitCode },
    );
  }
  if (/moov atom not found/i.test(run.stderrTail)) {
    return new AppError(
      'input_incomplete',
      'The file has no readable moov atom, so it was not finished writing.',
      'Re-export or re-copy the source file before probing it again.',
      { reason: 'moov_missing', exit_code: run.exitCode },
    );
  }
  return new AppError(
    'input_unreadable',
    'ffprobe could not read the source file.',
    'Check the file integrity with `ffprobe`; if it fails there too, re-export the source.',
    {
      reason: 'probe_failed',
      exit_code: run.exitCode,
    },
  );
}

function randomId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
}
