import type { Database } from 'bun:sqlite';
import { statSync } from 'node:fs';
import { extname } from 'node:path';
import { AppError } from '../../infra/errors';
import { getMediaById } from '../repo/media';
import { getTaskById } from '../repo/tasks';

export interface FileBytesResponse {
  status: number;
  headers: Record<string, string>;
  body: Blob | string | null;
}

const CONTENT_TYPES: Record<string, string> = {
  '.avi': 'video/x-msvideo',
  '.m2ts': 'video/mp2t',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.mts': 'video/mp2t',
  '.ts': 'video/mp2t',
  '.webm': 'video/webm',
  '.wmv': 'video/x-ms-wmv',
};

/**
 * `GET/HEAD /api/media/:id/file` (interface.md §5.5). Only `media.path` is
 * served; the route accepts no path parameter. Single-range requests answer
 * 206, unsatisfiable ranges 416; anything else is a plain 200.
 */
export function readMediaFile(
  db: Database,
  mediaId: string,
  rangeHeader: string | undefined,
  headOnly: boolean,
): FileBytesResponse {
  const media = getMediaById(db, mediaId);
  if (!media) {
    throw new AppError(
      'not_found',
      'The requested media does not exist.',
      'Probe the source again, or check the media id.',
      { reason: 'media_not_found' },
    );
  }

  const response = readFileBytes(media.path, rangeHeader, headOnly);
  if (!response) {
    throw new AppError(
      'not_found',
      'The source file is no longer available at its probed path.',
      'Move the file back, or probe it again to record the new location.',
      { reason: 'media_file_missing' },
    );
  }
  return response;
}

/**
 * `GET/HEAD /api/tasks/:id/file` (interface.md §5.5/§8). Only that row's
 * `output_path` is served; a missing task is `not_found` and a cleaned trial
 * output is a plain 404 the UI renders as "already cleaned".
 */
export function readTaskFile(
  db: Database,
  taskId: string,
  rangeHeader: string | undefined,
  headOnly: boolean,
): FileBytesResponse {
  const task = getTaskById(db, taskId);
  if (!task) {
    throw new AppError(
      'not_found',
      'The requested task does not exist.',
      'Check the id, or run `ffbeacon status` to list current tasks.',
      { reason: 'task_not_found' },
    );
  }

  const response = task.output_path ? readFileBytes(task.output_path, rangeHeader, headOnly) : null;
  if (!response) {
    throw new AppError(
      'not_found',
      'The task output is no longer on disk; trial outputs are cleaned up.',
      'Open the source file instead, or create the trial again.',
      { reason: 'output_missing' },
    );
  }
  return response;
}

/**
 * Byte-range/HEAD response for one concrete file. Returns null when the file
 * cannot be read so each route maps a vanished file to its own documented 404.
 */
export function readFileBytes(
  filePath: string,
  rangeHeader: string | undefined,
  headOnly: boolean,
): FileBytesResponse | null {
  let size: number;
  try {
    const stats = statSync(filePath);
    if (!stats.isFile()) {
      return null;
    }
    size = stats.size;
  } catch {
    return null;
  }

  const headers: Record<string, string> = {
    'Accept-Ranges': 'bytes',
    'Content-Type': contentTypeFor(filePath),
    'Cache-Control': 'no-store',
  };

  const range = parseRange(rangeHeader, size);
  if (range === 'unsatisfiable') {
    return {
      status: 416,
      headers: { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' },
      body: null,
    };
  }

  if (range) {
    const length = range.end - range.start + 1;
    return {
      status: 206,
      headers: {
        ...headers,
        'Content-Length': String(length),
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      },
      body: headOnly ? null : Bun.file(filePath).slice(range.start, range.end + 1),
    };
  }

  return {
    status: 200,
    headers: { ...headers, 'Content-Length': String(size) },
    body: headOnly || size === 0 ? null : Bun.file(filePath),
  };
}

export interface ByteRange {
  start: number;
  end: number;
}

/**
 * RFC 9110 single-range parsing. A missing, malformed or multi-range header is
 * ignored (full response) except for a syntactically valid `bytes=` range that
 * cannot be satisfied, which is 416.
 */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | 'unsatisfiable' | null {
  if (header === undefined) {
    return null;
  }
  const value = header.trim();
  if (!value.toLowerCase().startsWith('bytes=')) {
    return null;
  }
  const spec = value.slice('bytes='.length).trim();
  if (spec.includes(',')) {
    return null;
  }
  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match) {
    return null;
  }
  const [, startRaw, endRaw] = match;
  if (startRaw === '' && endRaw === '') {
    return 'unsatisfiable';
  }

  if (startRaw === '') {
    // Suffix range: the last N bytes.
    const suffix = Number(endRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return 'unsatisfiable';
    }
    if (size === 0) {
      return 'unsatisfiable';
    }
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(startRaw);
  const end = endRaw === '' ? size - 1 : Number(endRaw);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    return 'unsatisfiable';
  }
  if (start >= size || start > end) {
    return 'unsatisfiable';
  }
  return { start, end: Math.min(end, size - 1) };
}

function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}
