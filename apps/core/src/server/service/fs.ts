import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, join, resolve, win32 } from 'node:path';
import {
  FS_ENTRY_LIMIT,
  type FsData,
  type FsEntry,
  type FsMode,
  type FsRoot,
  fsDataSchema,
} from '@ffbeacon/contract';
import { AppError } from '../../infra/errors';

/** Extensions offered in `mode=files`; everything else stays hidden. */
export const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set([
  '.3g2',
  '.3gp',
  '.asf',
  '.avi',
  '.divx',
  '.dv',
  '.f4v',
  '.flv',
  '.m2ts',
  '.m2v',
  '.m4v',
  '.mkv',
  '.mov',
  '.mp4',
  '.mpe',
  '.mpeg',
  '.mpg',
  '.mts',
  '.mxf',
  '.ogv',
  '.rm',
  '.rmvb',
  '.ts',
  '.vob',
  '.webm',
  '.wmv',
]);

/**
 * One collator for every directory listing: numeric-aware (2 < 10) and
 * locale-aware (Chinese titles in pinyin order). Not tied to any one folder.
 */
const NAME_COLLATOR = new Intl.Collator('zh-Hans-CN', {
  numeric: true,
  sensitivity: 'base',
});

export interface FsStat {
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
}

/**
 * File-system browser dependencies. Synchronous and read-only by design; the
 * whole surface is behind the local auth middleware.
 */
export interface FsIo {
  platform: NodeJS.Platform;
  home: string;
  stat(path: string): FsStat | null;
  list(path: string): string[] | null;
  exists(path: string): boolean;
}

export const defaultFsIo: FsIo = {
  platform: process.platform,
  home: homedir(),
  stat(path) {
    try {
      const stats = statSync(path);
      return {
        isDirectory: stats.isDirectory(),
        size: stats.size,
        mtimeMs: Math.round(stats.mtimeMs),
      };
    } catch {
      return null;
    }
  },
  list(path) {
    try {
      return readdirSync(path);
    } catch {
      return null;
    }
  },
  exists: existsSync,
};

export interface FsQuery {
  path?: string;
  mode?: string;
}

/**
 * `GET /api/fs` (interface.md §5.5): read-only listing. `mode=files` returns
 * directories plus common video files, `mode=dirs` only directories.
 */
export function listDirectory(query: FsQuery, io: FsIo = defaultFsIo): FsData {
  const mode = parseMode(query.mode);
  const rawPath = query.path?.trim() ?? '';
  const requested = rawPath === '' ? io.home : rawPath;
  if (requested.includes('\0')) {
    throw invalidPath('nul_byte');
  }

  const normalized = normalizePath(requested, io.platform);
  const stats = io.stat(normalized);
  if (!stats) {
    throw invalidPath('not_found');
  }
  if (!stats.isDirectory) {
    throw new AppError(
      'fs_not_directory',
      'The selected path is not a directory.',
      'Choose a folder, or switch to the file picker.',
      { reason: 'not_a_directory' },
    );
  }

  const names = io.list(normalized);
  if (names === null) {
    throw invalidPath('list_failed');
  }

  const entries: FsEntry[] = [];
  for (const name of names) {
    const entryPath = join(normalized, name);
    const entryStats = io.stat(entryPath);
    if (!entryStats) {
      // A vanished or unreadable entry must not fail the whole listing.
      continue;
    }
    const directory = entryStats.isDirectory;
    if (mode === 'dirs' && !directory) {
      continue;
    }
    const ext = directory ? null : extensionOf(name);
    if (mode === 'files' && !directory && (ext === null || !VIDEO_EXTENSIONS.has(ext))) {
      continue;
    }
    entries.push({
      name,
      path: entryPath,
      kind: directory ? 'dir' : 'file',
      size: directory ? null : entryStats.size,
      mtime_ms: Math.max(0, entryStats.mtimeMs),
      ext,
    });
  }

  entries.sort((left, right) => {
    if (left.kind !== right.kind) {
      return left.kind === 'dir' ? -1 : 1;
    }
    // Natural, locale-aware order: `第2集` before `第10集`, digits compare as
    // numbers, and Chinese titles sort by pinyin rather than code point.
    return NAME_COLLATOR.compare(left.name, right.name);
  });

  // One listing stays bounded (interface.md §5.5); the UI shows a hint instead
  // of paginating, and `truncated` tells it that more entries exist.
  const truncated = entries.length > FS_ENTRY_LIMIT;
  const page = truncated ? entries.slice(0, FS_ENTRY_LIMIT) : entries;

  const parent = dirname(normalized);
  return fsDataSchema.parse({
    path: normalized,
    parent: parent === normalized ? null : parent,
    roots: windowsRoots(io),
    entries: page,
    truncated,
  });
}

function parseMode(raw: string | undefined): FsMode {
  if (raw === undefined || raw.trim() === '') {
    return 'files';
  }
  const mode = raw.trim();
  if (mode === 'files' || mode === 'dirs') {
    return mode;
  }
  throw new AppError(
    'parameter_invalid',
    'The fs mode must be `files` or `dirs`.',
    'Pass mode=files to pick a source file, or mode=dirs to pick an output folder.',
    { fields: [{ field: 'mode', reason: 'not files|dirs' }] },
  );
}

/** `D:` means the drive root in Windows Explorer; resolve it the same way. */
function normalizePath(raw: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') {
    return resolve(raw);
  }
  if (/^[a-zA-Z]:$/.test(raw)) {
    return `${raw}\\`;
  }
  // UNC shares (`\\server\share`) are ordinary OS paths: opening them uses the
  // credentials and SMB/other provider already configured in Windows. Resolve
  // via win32 so `/`-style input normalizes even when tests run elsewhere.
  if (/^[\\/]{2}/.test(raw)) {
    return win32.resolve(raw.replaceAll('/', '\\'));
  }
  return resolve(raw);
}

function windowsRoots(io: FsIo): FsRoot[] {
  if (io.platform !== 'win32') {
    return [];
  }
  const roots: FsRoot[] = [...quickAccessRoots(io)];
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    const root = `${letter}:\\`;
    if (io.exists(root)) {
      roots.push({ name: `${letter}:`, path: root });
    }
  }
  return roots;
}

/**
 * Desktop/Documents/Videos/Downloads/Pictures shortcuts. Redirected folders
 * often live under OneDrive, so both spellings are probed; the first existing
 * directory wins. Labels are user-facing Chinese.
 */
function quickAccessRoots(io: FsIo): FsRoot[] {
  const candidates: Array<{ name: string; folders: string[] }> = [
    { name: '桌面', folders: ['Desktop', 'OneDrive\\Desktop'] },
    { name: '文档', folders: ['Documents', 'OneDrive\\Documents'] },
    { name: '视频', folders: ['Videos', 'OneDrive\\Videos'] },
    { name: '下载', folders: ['Downloads', 'OneDrive\\Downloads'] },
    { name: '图片', folders: ['Pictures', 'OneDrive\\Pictures'] },
  ];
  const roots: FsRoot[] = [];
  for (const candidate of candidates) {
    for (const folder of candidate.folders) {
      const path = join(io.home, folder);
      if (io.stat(path)?.isDirectory === true) {
        roots.push({ name: candidate.name, path });
        break;
      }
    }
  }
  return roots;
}

function extensionOf(name: string): string | null {
  const ext = extname(name).toLowerCase();
  return ext === '' ? null : ext;
}

function invalidPath(reason: string): AppError {
  return new AppError(
    'fs_path_invalid',
    'The selected path does not exist or cannot be listed.',
    'Check the path, or pick a different folder or drive. Network shares such as \\\\server\\share work when they are reachable and the account running FFBeacon can read them.',
    { reason },
  );
}
