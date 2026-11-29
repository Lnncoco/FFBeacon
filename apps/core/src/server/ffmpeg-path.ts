import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FfmpegInfo } from '@ffbeacon/contract';
import { parseFfmpegVersion } from '@ffbeacon/ffmpeg';

export interface FfmpegDetectionDeps {
  exists?: (path: string) => boolean;
  which?: (name: string) => string | null;
  runVersion?: (path: string) => string | null;
  platform?: NodeJS.Platform;
  /** `<数据目录>`: the one-click install writes into its `ffmpeg/bin/`. */
  dataDir?: string;
}

export interface FfmpegConfig {
  path: string | null;
  ffprobe_path: string | null;
}

/**
 * Lookup order (docs/spec.md §5.8): configured path -> one-click install in
 * `<dataDir>/ffmpeg/bin/` -> `bin/` next to the executable -> PATH. Missing
 * ffmpeg is not fatal; the UI shows a banner and info carries a warning.
 */
export function detectFfmpeg(
  config: FfmpegConfig,
  execDir: string,
  deps: FfmpegDetectionDeps = {},
): FfmpegInfo {
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;
  const which = deps.which ?? ((name: string) => Bun.which(name));
  const runVersion = deps.runVersion ?? readFfmpegVersion;
  const binary = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const probeBinary = platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';

  let ffmpegPath: string | null = null;
  if (config.path && exists(config.path)) {
    ffmpegPath = config.path;
  } else {
    const installed =
      deps.dataDir === undefined ? null : join(deps.dataDir, 'ffmpeg', 'bin', binary);
    if (installed !== null && exists(installed)) {
      ffmpegPath = installed;
    } else {
      const beside = join(execDir, 'bin', binary);
      if (exists(beside)) {
        ffmpegPath = beside;
      } else {
        ffmpegPath = which('ffmpeg');
      }
    }
  }

  let ffprobePath: string | null = null;
  if (config.ffprobe_path && exists(config.ffprobe_path)) {
    ffprobePath = config.ffprobe_path;
  } else if (ffmpegPath) {
    const beside = join(dirname(ffmpegPath), probeBinary);
    if (exists(beside)) {
      ffprobePath = beside;
    } else {
      ffprobePath = which('ffprobe');
    }
  } else {
    ffprobePath = which('ffprobe');
  }

  return {
    path: ffmpegPath,
    version: ffmpegPath ? runVersion(ffmpegPath) : null,
    ffprobe: ffprobePath,
  };
}

function readFfmpegVersion(path: string): string | null {
  try {
    const proc = Bun.spawnSync({
      cmd: [path, '-version'],
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return parseFfmpegVersion(new TextDecoder().decode(proc.stdout));
  } catch {
    return null;
  }
}
