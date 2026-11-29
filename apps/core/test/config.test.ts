import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configSchema, DEFAULT_CONFIG } from '@ffbeacon/contract';
import { loadConfig } from '../src/server/config';
import { dataPaths, resolveDataDir } from '../src/server/paths';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ffbeacon-config-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('data directory resolution', () => {
  const base = {
    platform: 'win32' as NodeJS.Platform,
    env: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' },
    home: 'C:\\Users\\me',
    execDir: 'C:\\Apps\\FFBeacon',
    markerExists: () => false,
  };

  test('uses LOCALAPPDATA on Windows', () => {
    expect(resolveDataDir({ ...base, portable: false })).toBe(
      'C:\\Users\\me\\AppData\\Local\\FFBeacon',
    );
  });

  test('portable flag writes next to the executable', () => {
    expect(resolveDataDir({ ...base, portable: true })).toBe('C:\\Apps\\FFBeacon\\data');
  });

  test('portable.marker also selects the local data directory', () => {
    expect(
      resolveDataDir({
        ...base,
        portable: false,
        markerExists: (path) => path.endsWith('portable.marker'),
      }),
    ).toBe('C:\\Apps\\FFBeacon\\data');
  });

  test('falls back to ~/AppData/Local when LOCALAPPDATA is absent', () => {
    expect(resolveDataDir({ ...base, env: {}, portable: false })).toBe(
      'C:\\Users\\me\\AppData\\Local\\FFBeacon',
    );
  });

  test('uses XDG_DATA_HOME off Windows', () => {
    expect(
      resolveDataDir({
        ...base,
        platform: 'linux',
        env: { XDG_DATA_HOME: '/home/me/.local/share' },
        home: '/home/me',
        execDir: '/opt/ffbeacon',
        portable: false,
      }),
    ).toBe(join('/home/me/.local/share', 'FFBeacon'));
  });

  test('exposes the documented layout', () => {
    const paths = dataPaths('C:\\data\\FFBeacon');
    expect(paths.dbFile.endsWith('ffbeacon.db')).toBe(true);
    expect(paths.configFile.endsWith('config.json')).toBe(true);
    expect(paths.serverFile.endsWith('server.json')).toBe(true);
    expect(paths.lockFile.endsWith('server.lock')).toBe(true);
  });
});

describe('config loading', () => {
  test('creates config.json with defaults on first start', () => {
    const dir = tempDir();
    const path = join(dir, 'config.json');
    const loaded = loadConfig(path);
    expect(loaded.created).toBe(true);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config).toEqual(DEFAULT_CONFIG);
    expect(configSchema.parse(JSON.parse(readFileSync(path, 'utf8')))).toEqual(DEFAULT_CONFIG);
  });

  test('tolerates a UTF-8 BOM and keeps valid values', () => {
    const dir = tempDir();
    const path = join(dir, 'config.json');
    const custom = {
      ...DEFAULT_CONFIG,
      server: { port: 8123, open_browser: false },
    };
    writeFileSync(path, `\uFEFF${JSON.stringify(custom)}`, 'utf8');
    const loaded = loadConfig(path);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config.server).toEqual({ port: 8123, open_browser: false });
  });

  test('fills document links when configs predate the section', () => {
    const dir = tempDir();
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ ...DEFAULT_CONFIG, documents: undefined }), 'utf8');
    const loaded = loadConfig(path);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config.documents).toEqual(DEFAULT_CONFIG.documents);
  });

  test('rejects a non-http download link as an invalid config', () => {
    const dir = tempDir();
    const path = join(dir, 'config.json');
    writeFileSync(
      path,
      JSON.stringify({ ...DEFAULT_CONFIG, documents: { ffmpeg_download: 'javascript:alert(1)' } }),
      'utf8',
    );
    const loaded = loadConfig(path);
    expect(loaded.config).toEqual(DEFAULT_CONFIG);
    expect(loaded.warnings[0]?.code).toBe('config_invalid');
  });

  test('falls back to defaults with a warning when JSON is broken', () => {
    const dir = tempDir();
    const path = join(dir, 'config.json');
    writeFileSync(path, '{not json', 'utf8');
    const loaded = loadConfig(path);
    expect(loaded.config).toEqual(DEFAULT_CONFIG);
    expect(loaded.warnings[0]?.code).toBe('config_invalid');
    // A broken file is not overwritten.
    expect(readFileSync(path, 'utf8')).toBe('{not json');
  });

  test('falls back when the schema does not match', () => {
    const dir = tempDir();
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ schema: 1 }), 'utf8');
    const loaded = loadConfig(path);
    expect(loaded.config).toEqual(DEFAULT_CONFIG);
    expect(loaded.warnings[0]?.code).toBe('config_invalid');
  });

  test('a read failure warns generically without leaking the local path', () => {
    const dir = tempDir();
    const path = join(dir, 'config.json');
    // A directory cannot be read as a file; that exercises the catch branch.
    mkdirSync(path);
    const loaded = loadConfig(path);
    expect(loaded.config).toEqual(DEFAULT_CONFIG);
    expect(loaded.warnings[0]?.code).toBe('config_invalid');
    expect(loaded.warnings[0]?.message).toBe(
      'config.json could not be read; defaults are in effect.',
    );
    expect(loaded.warnings[0]?.message).not.toContain(dir);
  });
});
