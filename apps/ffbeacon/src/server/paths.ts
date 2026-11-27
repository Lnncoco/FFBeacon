import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export interface DataDirInput {
  portable: boolean;
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  execDir: string;
  markerExists?: (path: string) => boolean;
}

/**
 * interface.md §4.3: default to LOCALAPPDATA on Windows, an XDG fallback
 * elsewhere, and only use `<exe>/data` when explicitly portable or when a
 * `portable.marker` sits next to the executable.
 */
export function resolveDataDir(input: DataDirInput): string {
  const markerExists = input.markerExists ?? existsSync;
  if (input.portable || markerExists(join(input.execDir, 'portable.marker'))) {
    return join(input.execDir, 'data');
  }
  if (input.platform === 'win32') {
    const localAppData = input.env.LOCALAPPDATA?.trim() || join(input.home, 'AppData', 'Local');
    return join(localAppData, 'FFBeacon');
  }
  const xdgData = input.env.XDG_DATA_HOME?.trim() || join(input.home, '.local', 'share');
  return join(xdgData, 'FFBeacon');
}

/**
 * In dev (`bun run src/main.ts`) `process.execPath` is the Bun binary, so the
 * executable directory is meaningless. Use the app directory instead.
 */
export function resolveExecutableDir(execPath: string, devDir: string): string {
  const name = basename(execPath).toLowerCase();
  if (name === 'bun' || name === 'bun.exe') {
    return resolve(devDir);
  }
  return dirname(execPath);
}

export interface DataPaths {
  root: string;
  dbDir: string;
  dbFile: string;
  logsDir: string;
  rawLogsDir: string;
  tmpDir: string;
  configFile: string;
  serverFile: string;
  lockFile: string;
}

export function dataPaths(root: string): DataPaths {
  const dbDir = join(root, 'db');
  const logsDir = join(root, 'logs');
  return {
    root,
    dbDir,
    dbFile: join(dbDir, 'ffbeacon.db'),
    logsDir,
    rawLogsDir: join(logsDir, 'raw'),
    tmpDir: join(root, 'tmp'),
    configFile: join(root, 'config.json'),
    serverFile: join(root, 'server.json'),
    lockFile: join(root, 'server.lock'),
  };
}

export function ensureDataDirs(paths: DataPaths): void {
  for (const dir of [paths.root, paths.dbDir, paths.logsDir, paths.rawLogsDir, paths.tmpDir]) {
    mkdirSync(dir, { recursive: true });
  }
}
