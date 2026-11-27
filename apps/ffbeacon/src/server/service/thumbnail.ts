import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../errors';
import { runProcess } from '../process';
import { getMediaById, mediaFactsOf } from '../repo/media';
import { getTaskById } from '../repo/tasks';

export interface ThumbnailRunInput {
  ffmpegPath: string;
  inputPath: string;
  atMs: number;
  outputPath: string;
}

export interface ThumbnailRunResult {
  ok: boolean;
  exitCode: number;
  timedOut: boolean;
}

export type ThumbnailRunner = (input: ThumbnailRunInput) => Promise<ThumbnailRunResult>;

export const defaultThumbnailRunner: ThumbnailRunner = async (input) => {
  const result = await runProcess(
    [
      input.ffmpegPath,
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      (input.atMs / 1000).toFixed(3),
      '-i',
      input.inputPath,
      '-frames:v',
      '1',
      '-an',
      '-sn',
      '-q:v',
      '3',
      '-f',
      'image2',
      input.outputPath,
    ],
    { timeoutMs: 30_000 },
  );
  return { ok: result.exitCode === 0, exitCode: result.exitCode, timedOut: result.timedOut };
};

export interface ThumbnailDeps {
  ffmpegPath: string | null;
  thumbsDir: string;
  run?: ThumbnailRunner;
}

export interface ThumbnailFile {
  path: string;
  size: number;
  contentType: 'image/jpeg';
}

/**
 * Cache-key material plus the input for one frame extraction. `key` must
 * identify the exact bytes being sampled (media: id + fingerprint; task: id +
 * output path + size + mtime), so a re-created file cannot serve a stale frame.
 */
export interface ThumbnailRequest {
  key: string[];
  inputPath: string;
  atMsRaw: string | undefined;
  durationMs: number | null;
}

/**
 * `GET /api/media/:id/thumbnail` (interface.md §5.5). Frames are extracted with
 * the configured ffmpeg and cached under `<data>/tmp/thumbs`, keyed by media id,
 * fingerprint and timestamp so a re-probe cannot serve a stale frame.
 */
export async function createMediaThumbnail(
  db: Database,
  mediaId: string,
  atMsRaw: string | undefined,
  deps: ThumbnailDeps,
): Promise<ThumbnailFile> {
  const media = getMediaById(db, mediaId);
  if (!media) {
    throw new AppError(
      'not_found',
      'The requested media does not exist.',
      'Probe the source first; thumbnails are only available for probed media.',
      { reason: 'media_not_found' },
    );
  }

  const facts = mediaFactsOf(media);
  return createThumbnail(
    {
      key: [media.id, media.fingerprint_sha256 ?? ''],
      inputPath: media.path,
      atMsRaw,
      durationMs: facts?.duration_ms ?? null,
    },
    deps,
  );
}

/**
 * `GET /api/tasks/:id/thumbnail` (interface.md §5.5). Same extractor and cache
 * as the source preview; the only input is the task row's own `output_path`.
 * A cleaned trial output is a plain 404 (`output_missing`), never a failure.
 */
export async function createTaskThumbnail(
  db: Database,
  taskId: string,
  atMsRaw: string | undefined,
  deps: ThumbnailDeps,
): Promise<ThumbnailFile> {
  const task = getTaskById(db, taskId);
  if (!task) {
    throw new AppError(
      'not_found',
      'The requested task does not exist.',
      'Check the id, or run `ffbeacon status` to list current tasks.',
      { reason: 'task_not_found' },
    );
  }

  const fingerprint = task.output_path ? outputFingerprint(task.output_path) : null;
  if (!task.output_path || !fingerprint) {
    throw new AppError(
      'not_found',
      'The task output is no longer on disk; trial outputs are cleaned up.',
      'Open the source file instead, or create the trial again.',
      { reason: 'output_missing' },
    );
  }

  const media = task.media_id ? getMediaById(db, task.media_id) : null;
  return createThumbnail(
    {
      key: [task.id, task.output_path, String(fingerprint.size), String(fingerprint.mtimeMs)],
      inputPath: task.output_path,
      atMsRaw,
      durationMs: mediaFactsOf(media)?.duration_ms ?? 0,
    },
    deps,
  );
}

/** Path-based core shared by the media and task thumbnail routes. */
export async function createThumbnail(
  request: ThumbnailRequest,
  deps: ThumbnailDeps,
): Promise<ThumbnailFile> {
  const requestedMs = parseAtMs(request.atMsRaw);
  const atMs = clampAtMs(requestedMs, request.durationMs);

  const key = createHash('sha256')
    .update(`${[...request.key, String(atMs)].join('\0')}`)
    .digest('hex')
    .slice(0, 32);
  const finalPath = join(deps.thumbsDir, `${key}.jpg`);
  const cachedSize = fileSize(finalPath);
  if (cachedSize !== null) {
    return { path: finalPath, size: cachedSize, contentType: 'image/jpeg' };
  }

  if (deps.ffmpegPath === null) {
    throw new AppError(
      'ffmpeg_missing',
      'ffmpeg was not found, so a thumbnail cannot be extracted.',
      'Install ffmpeg, put it under ./bin, or set ffmpeg.path in config.json.',
      {},
    );
  }

  mkdirSync(deps.thumbsDir, { recursive: true });
  const tempPath = `${finalPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp.jpg`;
  const run = deps.run ?? defaultThumbnailRunner;
  let result: ThumbnailRunResult;
  try {
    result = await run({
      ffmpegPath: deps.ffmpegPath,
      inputPath: request.inputPath,
      atMs,
      outputPath: tempPath,
    });
  } catch {
    cleanup(tempPath);
    throw thumbnailFailed('runner_error', -1);
  }

  if (!result.ok || !existsSync(tempPath) || statSync(tempPath).size === 0) {
    cleanup(tempPath);
    throw thumbnailFailed(result.timedOut ? 'timeout' : 'ffmpeg_failed', result.exitCode);
  }

  try {
    if (existsSync(finalPath)) {
      rmSync(finalPath, { force: true });
    }
    renameSync(tempPath, finalPath);
  } catch {
    // A concurrent request may have published the same key first. Its file is
    // just as valid as ours; only report failure when no cache file exists.
    const racedSize = fileSize(finalPath);
    cleanup(tempPath);
    if (racedSize !== null) {
      return { path: finalPath, size: racedSize, contentType: 'image/jpeg' };
    }
    throw thumbnailFailed('cache_write_failed', result.exitCode);
  }

  const size = fileSize(finalPath);
  if (size === null) {
    throw thumbnailFailed('cache_write_failed', result.exitCode);
  }
  return { path: finalPath, size, contentType: 'image/jpeg' };
}

function outputFingerprint(path: string): { size: number; mtimeMs: number } | null {
  try {
    const stats = statSync(path);
    return stats.isFile() ? { size: stats.size, mtimeMs: Math.round(stats.mtimeMs) } : null;
  } catch {
    return null;
  }
}

function fileSize(path: string): number | null {
  try {
    const stats = statSync(path);
    return stats.isFile() && stats.size > 0 ? stats.size : null;
  } catch {
    return null;
  }
}

function parseAtMs(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') {
    return null;
  }
  const value = raw.trim();
  if (!/^\d+$/.test(value)) {
    throw new AppError(
      'parameter_invalid',
      '`at_ms` must be a non-negative integer.',
      'Pass a millisecond offset within the source duration.',
      { fields: [{ field: 'at_ms', reason: 'not a non-negative integer' }] },
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new AppError(
      'parameter_invalid',
      '`at_ms` is out of range.',
      'Pass a millisecond offset within the source duration.',
      { fields: [{ field: 'at_ms', reason: 'out of range' }] },
    );
  }
  return parsed;
}

/** Default frame is 10% of the duration; an explicit offset is clamped inside it. */
function clampAtMs(requestedMs: number | null, durationMs: number | null): number {
  const fallback = durationMs !== null && durationMs > 0 ? Math.floor(durationMs * 0.1) : 0;
  if (requestedMs === null) {
    return fallback;
  }
  if (durationMs !== null && durationMs > 0) {
    return Math.min(requestedMs, durationMs - 1);
  }
  return requestedMs;
}

function thumbnailFailed(reason: string, exitCode: number): AppError {
  return new AppError(
    'thumbnail_failed',
    'A thumbnail could not be extracted for this source.',
    'Try another timestamp, or check that ffmpeg can decode the file.',
    { reason, exit_code: exitCode },
  );
}

function cleanup(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Best effort; the cache directory is cleaned at startup in a later phase.
  }
}
