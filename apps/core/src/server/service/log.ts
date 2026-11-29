import type { Database } from 'bun:sqlite';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import type { TaskLogData } from '@ffbeacon/contract';
import { AppError } from '../errors';
import { getTaskById } from '../repo/tasks';

/** interface.md §8: a single log read returns at most the last 1 MiB. */
export const MAX_LOG_BYTES = 1024 * 1024;
export const DEFAULT_LOG_TAIL = 50;
const TAIL_LINE_LIMIT = 64 * 1024;

export interface LogQuery {
  tail?: string;
  cursor?: string;
}

/**
 * `GET /api/tasks/:id/log` (interface.md §8).
 *
 * The cursor is an opaque base64url encoding of a byte offset, so a client can
 * keep reading a growing log without re-downloading what it already has:
 * - no cursor: read the last `tail` complete lines, return the file size;
 * - cursor: read forward from that offset, stop at the last complete newline
 *   and return the offset just past it (`eof` is then false until the tail is
 *   consumed).
 */
export function readTaskLog(db: Database, id: string, query: LogQuery): TaskLogData {
  const row = getTaskById(db, id);
  if (!row) {
    throw new AppError(
      'not_found',
      'The requested task does not exist.',
      'Check the id, or run `ffbeacon status` to list current tasks.',
      { reason: 'task_not_found' },
    );
  }
  const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
  const tail = parseTail(query.tail);

  const path = row.log_path;
  if (!path) {
    return { lines: [], cursor: encodeCursor(0), eof: true };
  }
  const size = fileSize(path);
  if (size === null) {
    return { lines: [], cursor: encodeCursor(0), eof: true };
  }

  if (cursor === null) {
    const start = Math.max(0, size - MAX_LOG_BYTES);
    const buffer = readRangeBuffer(path, start, size - start);
    if (!buffer) {
      return { lines: [], cursor: encodeCursor(size), eof: true };
    }
    const end = lastNewlineByte(buffer);
    if (end < 0) {
      // No complete line in the window yet; keep the cursor at the window start
      // so the next read sees the finished line instead of its tail.
      return { lines: [], cursor: encodeCursor(start), eof: true };
    }
    let lines = splitLines(buffer.subarray(0, end + 1).toString('utf8'));
    if (start > 0 && lines.length > 0) {
      // The first line may be cut in half by the window; drop it.
      lines = lines.slice(1);
    }
    return { lines: lines.slice(-tail), cursor: encodeCursor(start + end + 1), eof: true };
  }

  const start = Math.min(cursor, size);
  if (start >= size) {
    return { lines: [], cursor: encodeCursor(size), eof: true };
  }
  const end = Math.min(size, start + MAX_LOG_BYTES);
  const buffer = readRangeBuffer(path, start, end - start);
  if (!buffer) {
    return { lines: [], cursor: encodeCursor(start), eof: false };
  }
  const lastNewline = lastNewlineByte(buffer);
  if (lastNewline < 0) {
    if (end >= size) {
      // The file ends without a newline; the whole remainder is one line.
      return { lines: splitLines(buffer.toString('utf8')), cursor: encodeCursor(size), eof: true };
    }
    // A single line longer than the window: advance instead of looping forever.
    return { lines: [], cursor: encodeCursor(end), eof: false };
  }
  // Cursor reads are bounded by the 1 MiB window only; `tail` is a
  // no-cursor convenience and must not silently drop backlog lines.
  const consumed = start + lastNewline + 1;
  return {
    lines: splitLines(buffer.subarray(0, lastNewline + 1).toString('utf8')),
    cursor: encodeCursor(consumed),
    eof: consumed >= size,
  };
}

/** `show` includes the last few log lines without a second round trip. */
export function readLogTail(path: string | null, count = 20): string[] {
  if (!path || count <= 0) {
    return [];
  }
  const size = fileSize(path);
  if (size === null || size === 0) {
    return [];
  }
  const start = Math.max(0, size - TAIL_LINE_LIMIT);
  const buffer = readRangeBuffer(path, start, size - start);
  if (!buffer) {
    return [];
  }
  const end = lastNewlineByte(buffer);
  if (end < 0) {
    return [];
  }
  let lines = splitLines(buffer.subarray(0, end + 1).toString('utf8'));
  if (start > 0 && lines.length > 0) {
    lines = lines.slice(1);
  }
  return lines.slice(-count);
}

export function encodeCursor(offset: number): string {
  return Buffer.from(String(offset), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): number {
  const invalid = (): never => {
    throw new AppError(
      'parameter_invalid',
      'The log cursor is not valid.',
      'Pass back the `cursor` value from the previous log response, or omit it for the tail.',
      { fields: [{ field: 'cursor', reason: 'invalid_cursor' }] },
    );
  };
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) {
    invalid();
  }
  let text: string;
  try {
    text = Buffer.from(raw, 'base64url').toString('utf8');
  } catch {
    return invalid();
  }
  if (!/^\d+$/.test(text)) {
    return invalid();
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < 0) {
    return invalid();
  }
  return value;
}

function parseTail(raw: string | undefined): number {
  if (raw === undefined) {
    return DEFAULT_LOG_TAIL;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new AppError(
      'parameter_invalid',
      'The log tail size is not valid.',
      `Use an integer between 1 and 100000 (default ${DEFAULT_LOG_TAIL}).`,
      { fields: [{ field: 'tail', reason: 'not_a_positive_integer' }] },
    );
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > 100000) {
    throw new AppError(
      'parameter_invalid',
      'The log tail size is out of range.',
      `Use an integer between 1 and 100000 (default ${DEFAULT_LOG_TAIL}).`,
      { fields: [{ field: 'tail', reason: 'out_of_range' }] },
    );
  }
  return value;
}

function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .filter((line, index, all) => !(index === all.length - 1 && line === ''));
}

function fileSize(path: string): number | null {
  try {
    const stats = statSync(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

function lastNewlineByte(buffer: Buffer): number {
  return buffer.lastIndexOf(0x0a);
}

function readRangeBuffer(path: string, start: number, length: number): Buffer | null {
  if (length <= 0) {
    return Buffer.alloc(0);
  }
  let fd: number | null = null;
  try {
    fd = openSync(path, 'r');
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const read = readSync(fd, buffer, offset, length - offset, start + offset);
      if (read <= 0) {
        break;
      }
      offset += read;
    }
    return buffer.subarray(0, offset);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Nothing useful to do if closing fails.
      }
    }
  }
}
