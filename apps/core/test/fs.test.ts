import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { FS_ENTRY_LIMIT } from '@ffbeacon/contract';
import { type FsIo, type FsStat, listDirectory, VIDEO_EXTENSIONS } from '../src/server/service/fs';

interface FakeEntry {
  kind: 'dir' | 'file';
  size?: number;
}

interface FakeFs {
  io: FsIo;
  entries: Map<string, FakeEntry>;
  listings: Map<string, string[]>;
  missingEntries: Set<string>;
  listFailure: Set<string>;
  drives: Set<string>;
}

function fakeFs(entries: Record<string, FakeEntry>, listings: Record<string, string[]>): FakeFs {
  const state: FakeFs = {
    entries: new Map(Object.entries(entries)),
    listings: new Map(Object.entries(listings)),
    missingEntries: new Set(),
    listFailure: new Set(),
    drives: new Set(['C', 'D']),
    io: {
      platform: 'win32',
      home: 'C:\\Users\\tester',
      stat(path: string): FsStat | null {
        const entry = state.entries.get(path);
        if (!entry) {
          return null;
        }
        return {
          isDirectory: entry.kind === 'dir',
          size: entry.size ?? 0,
          mtimeMs: 1_700_000_000_000,
        };
      },
      list(path: string): string[] | null {
        if (state.listFailure.has(path)) {
          return null;
        }
        return state.listings.get(path) ?? null;
      },
      exists(path: string): boolean {
        return state.drives.has(path.slice(0, 1));
      },
    },
  };
  return state;
}

function expectError(run: () => unknown, code: string, reason?: string): void {
  try {
    run();
    throw new Error('expected a failure');
  } catch (error) {
    expect(error).toMatchObject({ code, ...(reason ? { details: { reason } } : {}) });
  }
}

describe('GET /api/fs listing', () => {
  test('defaults to the home directory in files mode', () => {
    const fs = fakeFs(
      {
        'C:\\Users\\tester': { kind: 'dir' },
        'C:\\Users\\tester\\a.mp4': { kind: 'file', size: 5 },
      },
      { 'C:\\Users\\tester': ['a.mp4'] },
    );
    const data = listDirectory({}, fs.io);
    expect(data.path).toBe('C:\\Users\\tester');
    expect(data.truncated).toBe(false);
    expect(data.entries).toEqual([
      {
        name: 'a.mp4',
        path: 'C:\\Users\\tester\\a.mp4',
        kind: 'file',
        size: 5,
        mtime_ms: 1_700_000_000_000,
        ext: '.mp4',
      },
    ]);
  });

  test('files mode keeps directories plus known video extensions only', () => {
    const dir = 'D:\\v';
    const fs = fakeFs(
      {
        [dir]: { kind: 'dir' },
        [join(dir, 'b.mkv')]: { kind: 'file', size: 10 },
        [join(dir, 'a.mp4')]: { kind: 'file', size: 10 },
        [join(dir, 'notes.txt')]: { kind: 'file', size: 10 },
        [join(dir, 'noext')]: { kind: 'file', size: 10 },
        [join(dir, 'out')]: { kind: 'dir' },
      },
      { [dir]: ['b.mkv', 'a.mp4', 'notes.txt', 'noext', 'out'] },
    );
    const data = listDirectory({ path: dir, mode: 'files' }, fs.io);
    expect(data.entries.map((entry) => [entry.name, entry.kind])).toEqual([
      ['out', 'dir'],
      ['a.mp4', 'file'],
      ['b.mkv', 'file'],
    ]);
    expect(data.entries[0]?.size).toBeNull();
    expect(data.entries[0]?.ext).toBeNull();
    expect(data.parent).toBe('D:\\');
  });

  test('dirs mode lists only directories', () => {
    const dir = 'D:\\v';
    const fs = fakeFs(
      {
        [dir]: { kind: 'dir' },
        [join(dir, 'a.mp4')]: { kind: 'file', size: 1 },
        [join(dir, 'z')]: { kind: 'dir' },
        [join(dir, 'A')]: { kind: 'dir' },
      },
      { [dir]: ['a.mp4', 'z', 'A'] },
    );
    const data = listDirectory({ path: dir, mode: 'dirs' }, fs.io);
    expect(data.entries.map((entry) => entry.name)).toEqual(['A', 'z']);
  });

  test('sorts numbers naturally and Chinese titles by pinyin', () => {
    const dir = 'D:\\课程';
    const names = ['第10集.mp4', '百度.mp4', '第2集.mp4', '阿里.mp4'];
    const fs = fakeFs(
      {
        [dir]: { kind: 'dir' },
        ...Object.fromEntries(names.map((name) => [join(dir, name), { kind: 'file', size: 1 }])),
      },
      { [dir]: names },
    );
    const data = listDirectory({ path: dir, mode: 'files' }, fs.io);
    expect(data.entries.map((entry) => entry.name)).toEqual([
      '阿里.mp4',
      '百度.mp4',
      '第2集.mp4',
      '第10集.mp4',
    ]);
  });

  test('quick access roots list known user folders before drives', () => {
    const home = 'C:\\Users\\tester';
    const fs = fakeFs(
      {
        'C:\\': { kind: 'dir' },
        [join(home, 'Desktop')]: { kind: 'dir' },
        [join(home, 'Videos')]: { kind: 'dir' },
        [join(home, 'Downloads')]: { kind: 'dir' },
        'C:\\Users': { kind: 'dir' },
      },
      { 'C:\\': ['Users'] },
    );
    const data = listDirectory({ path: 'C:', mode: 'dirs' }, fs.io);
    const names = data.roots.map((root) => root.name);
    expect(names.slice(0, 3)).toEqual(['桌面', '视频', '下载']);
    expect(names).toContain('C:');
  });

  test('a drive root has no parent and exposes existing roots', () => {
    const fs = fakeFs(
      { 'D:\\': { kind: 'dir' }, 'D:\\a.mp4': { kind: 'file', size: 1 } },
      { 'D:\\': ['a.mp4'] },
    );
    const data = listDirectory({ path: 'D:', mode: 'files' }, fs.io);
    expect(data.path).toBe('D:\\');
    expect(data.parent).toBeNull();
    expect(data.roots).toEqual([
      { name: 'C:', path: 'C:\\' },
      { name: 'D:', path: 'D:\\' },
    ]);
  });

  test('non-Windows keeps roots empty', () => {
    const home = resolve('ffbeacon-fs-home');
    const fs = fakeFs(
      { [home]: { kind: 'dir' }, [join(home, 'a.mp4')]: { kind: 'file', size: 1 } },
      { [home]: ['a.mp4'] },
    );
    fs.io.platform = 'linux';
    fs.io.home = home;
    const data = listDirectory({ path: home }, fs.io);
    expect(data.roots).toEqual([]);
  });

  test('UNC shares resolve and the share root has no parent', () => {
    const share = '\\\\nas\\media\\';
    const file = '\\\\nas\\media\\a.mp4';
    const fs = fakeFs(
      { [share]: { kind: 'dir' }, [file]: { kind: 'file', size: 2 } },
      { [share]: ['a.mp4'] },
    );

    const data = listDirectory({ path: '\\\\nas\\media' }, fs.io);
    expect(data.path).toBe(share);
    expect(data.parent).toBeNull();
    expect(data.entries).toEqual([
      {
        name: 'a.mp4',
        path: file,
        kind: 'file',
        size: 2,
        mtime_ms: 1_700_000_000_000,
        ext: '.mp4',
      },
    ]);

    // Address bars and file URIs often use forward slashes.
    expect(listDirectory({ path: '//nas/media' }, fs.io).path).toBe(share);
  });

  test('a folder inside a UNC share points back to the share root', () => {
    const dir = '\\\\nas\\media\\clips';
    const fs = fakeFs({ [dir]: { kind: 'dir' } }, { [dir]: [] });
    const data = listDirectory({ path: dir }, fs.io);
    expect(data.parent).toBe('\\\\nas\\media\\');
  });

  test('vanished entries are skipped, not fatal', () => {
    const dir = 'D:\\v';
    const fs = fakeFs({ [dir]: { kind: 'dir' } }, { [dir]: ['ghost.mp4', 'real.mp4'] });
    fs.entries.set('D:\\v\\real.mp4', { kind: 'file', size: 1 });
    const data = listDirectory({ path: dir }, fs.io);
    expect(data.entries.map((entry) => entry.name)).toEqual(['real.mp4']);
  });

  test('path and mode errors use fs_path_invalid / fs_not_directory / parameter_invalid', () => {
    const dir = 'D:\\v';
    const fs = fakeFs(
      { [dir]: { kind: 'dir' }, 'D:\\v\\a.mp4': { kind: 'file', size: 1 } },
      { [dir]: ['a.mp4'] },
    );
    expectError(
      () => listDirectory({ path: 'D:\\missing' }, fs.io),
      'fs_path_invalid',
      'not_found',
    );
    expectError(() => listDirectory({ path: 'D:\\v\\a.mp4' }, fs.io), 'fs_not_directory');
    expectError(() => listDirectory({ path: dir, mode: 'all' }, fs.io), 'parameter_invalid');
    expectError(() => listDirectory({ path: `${dir}\0x` }, fs.io), 'fs_path_invalid', 'nul_byte');

    fs.listFailure.add(dir);
    expectError(() => listDirectory({ path: dir }, fs.io), 'fs_path_invalid', 'list_failed');
  });

  test('the video extension list covers the formats ffprobe reads most', () => {
    for (const ext of ['.mp4', '.mkv', '.mov', '.avi', '.webm', '.m2ts', '.ts', '.mxf']) {
      expect(VIDEO_EXTENSIONS.has(ext)).toBe(true);
    }
    expect(VIDEO_EXTENSIONS.has('.txt')).toBe(false);
  });

  test('a listing stops at FS_ENTRY_LIMIT and reports truncation', () => {
    const dir = 'D:\\big';
    const names = Array.from({ length: FS_ENTRY_LIMIT + 5 }, (_, index) => `v${index}.mp4`);
    const entries: Record<string, FakeEntry> = { [dir]: { kind: 'dir' } };
    for (const name of names) {
      entries[join(dir, name)] = { kind: 'file', size: 1 };
    }
    const fs = fakeFs(entries, { [dir]: names });

    const data = listDirectory({ path: dir, mode: 'files' }, fs.io);
    expect(data.truncated).toBe(true);
    expect(data.entries).toHaveLength(FS_ENTRY_LIMIT);
    // Sort order is unchanged: the page starts at the alphabetically first name
    // and no name is repeated.
    expect(data.entries[0]?.name).toBe('v0.mp4');
    expect(new Set(data.entries.map((entry) => entry.name)).size).toBe(FS_ENTRY_LIMIT);
  });

  test('exactly FS_ENTRY_LIMIT entries are not truncated', () => {
    const dir = 'D:\\exact';
    const names = Array.from({ length: FS_ENTRY_LIMIT }, (_, index) => `v${index}.mp4`);
    const entries: Record<string, FakeEntry> = { [dir]: { kind: 'dir' } };
    for (const name of names) {
      entries[join(dir, name)] = { kind: 'file', size: 1 };
    }
    const fs = fakeFs(entries, { [dir]: names });
    const data = listDirectory({ path: dir, mode: 'files' }, fs.io);
    expect(data.truncated).toBe(false);
    expect(data.entries).toHaveLength(FS_ENTRY_LIMIT);
  });
});
