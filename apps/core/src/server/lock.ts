import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type LockFile, lockFileSchema } from '@ffbeacon/contract';

export interface LockDeps {
  isAlive?: (pid: number) => boolean;
}

export function lockPath(dataDir: string): string {
  return join(dataDir, 'server.lock');
}

export function readLock(dataDir: string): LockFile | null {
  const file = lockPath(dataDir);
  if (!existsSync(file)) {
    return null;
  }
  try {
    const parsed = lockFileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Creates `server.lock` with O_EXCL semantics. Existence plus a live pid is the
 * single-instance signal; the lock is not an advisory OS lock, but the pid and
 * `/api/info` check make takeover decisions explicit.
 */
export function tryAcquireLock(dataDir: string, info: LockFile): 'acquired' | 'held' {
  const file = lockPath(dataDir);
  try {
    writeFileSync(file, `${JSON.stringify(info)}\n`, { flag: 'wx', encoding: 'utf8' });
    return 'acquired';
  } catch (error) {
    if (isErrnoCode(error, 'EEXIST')) {
      return 'held';
    }
    throw error;
  }
}

export function releaseLock(dataDir: string, bootId: string): void {
  const current = readLock(dataDir);
  if (current && current.boot_id !== bootId) {
    return;
  }
  try {
    unlinkSync(lockPath(dataDir));
  } catch {
    // Already gone; release is best effort on shutdown.
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return isErrnoCode(error, 'EPERM');
  }
}

/**
 * Returns true when the lock has been removed because its owner is gone or the
 * lock file is corrupt. A live owner is never evicted.
 */
export function clearIfStale(dataDir: string, deps: LockDeps = {}): boolean {
  const file = lockPath(dataDir);
  if (!existsSync(file)) {
    return true;
  }
  const lock = readLock(dataDir);
  const isAlive = deps.isAlive ?? isProcessAlive;
  if (lock && isAlive(lock.pid)) {
    return false;
  }
  try {
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  );
}
