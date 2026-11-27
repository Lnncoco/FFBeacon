import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearIfStale,
  isProcessAlive,
  lockPath,
  readLock,
  releaseLock,
  tryAcquireLock,
} from '../src/server/lock';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ffbeacon-lock-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const info = {
  pid: 1234,
  boot_id: 'boot-a',
  created_at: '2026-11-19T00:00:00.000Z',
};

describe('single instance lock', () => {
  test('first acquire wins and the second is held', () => {
    const dir = tempDir();
    expect(tryAcquireLock(dir, info)).toBe('acquired');
    expect(tryAcquireLock(dir, { ...info, boot_id: 'boot-b' })).toBe('held');
    expect(readLock(dir)).toEqual(info);
  });

  test('release only removes the lock owned by the same boot', () => {
    const dir = tempDir();
    tryAcquireLock(dir, info);
    releaseLock(dir, 'other-boot');
    expect(readLock(dir)).toEqual(info);

    releaseLock(dir, info.boot_id);
    expect(readLock(dir)).toBeNull();
  });

  test('a stale lock is cleared when its pid is gone', () => {
    const dir = tempDir();
    writeFileSync(lockPath(dir), JSON.stringify({ ...info, pid: 999_999 }));
    expect(clearIfStale(dir, { isAlive: () => false })).toBe(true);
    expect(readLock(dir)).toBeNull();
    expect(tryAcquireLock(dir, info)).toBe('acquired');
  });

  test('a live lock is never evicted', () => {
    const dir = tempDir();
    tryAcquireLock(dir, info);
    expect(clearIfStale(dir, { isAlive: () => true })).toBe(false);
    expect(readLock(dir)).toEqual(info);
  });

  test('a corrupt lock file is treated as stale', () => {
    const dir = tempDir();
    writeFileSync(lockPath(dir), '{broken');
    expect(clearIfStale(dir, { isAlive: () => true })).toBe(true);
    expect(readLock(dir)).toBeNull();
  });

  test('isProcessAlive recognises this process and rejects impossible pids', () => {
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(999_999)).toBe(false);
    expect(isProcessAlive(0)).toBe(false);
  });
});
