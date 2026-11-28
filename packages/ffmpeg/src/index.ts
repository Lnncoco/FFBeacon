/**
 * Pure helpers only. This package must never spawn a process or touch the file
 * system; `apps/ffbeacon` owns execution.
 */

export * from './capabilities';
export * from './compiler';
export * from './probe';
export * from './progress';

const VERSION_PREFIX = 'ffmpeg version ';

/**
 * Extract the version token from `ffmpeg -version` output.
 *
 * Real banners look like:
 *   ffmpeg version 7.1.1-full_build-www.gyan.dev Copyright (c) ...
 *   ffmpeg version n7.0.2 Copyright (c) ...
 *   ffmpeg version git-2024-01-01-abc123 Copyright (c) ...
 */
export function parseFfmpegVersion(banner: string): string | null {
  for (const rawLine of banner.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith(VERSION_PREFIX)) {
      continue;
    }
    const token = line.slice(VERSION_PREFIX.length).trim().split(/\s+/)[0];
    if (token && token !== 'Copyright') {
      return token;
    }
  }
  return null;
}

/** ffprobe prints the same banner family; kept for symmetry and tests. */
export function parseFfprobeVersion(banner: string): string | null {
  for (const rawLine of banner.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('ffprobe version ')) {
      continue;
    }
    const token = line.slice('ffprobe version '.length).trim().split(/\s+/)[0];
    if (token && token !== 'Copyright') {
      return token;
    }
  }
  return null;
}
