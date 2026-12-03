import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { type ErrorInfo, type FfmpegInstallState, makeError } from '@ffbeacon/contract';
import { parseFfmpegVersion } from '@ffbeacon/ffmpeg';
import { AppError } from '../../infra/errors';

/**
 * One-click ffmpeg fetch (docs/spec.md §5.8).
 *
 * The build is fetched from an official source plus a mirror, verified by
 * sha256, extracted into a staging directory and then moved into
 * `<dataDir>/ffmpeg/bin/` with rename (never a half-written binary). State is
 * a single in-process value: one install at a time, and the settings card
 * polls it instead of holding a long request open.
 */
export interface FfmpegSource {
  zip: string;
  /** A `.sha256` file or a `checksums.sha256`; parsed for the zip's name. */
  checksum: string;
}

const GYAN = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip';
const BTBN =
  'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip';

function defaultSources(): FfmpegSource[] {
  const override = process.env.FFBEACON_FFMPEG_SOURCES;
  if (override !== undefined && override.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(override);
      if (Array.isArray(parsed)) {
        return parsed.flatMap((item): FfmpegSource[] => {
          if (typeof item !== 'object' || item === null) {
            return [];
          }
          const { zip, checksum } = item as Record<string, unknown>;
          return typeof zip === 'string' && typeof checksum === 'string' ? [{ zip, checksum }] : [];
        });
      }
    } catch {
      // Fall through to the built-in list.
    }
  }
  return [
    { zip: GYAN, checksum: `${GYAN}.sha256` },
    {
      zip: BTBN,
      checksum: BTBN.replace(/[^/]+$/, 'checksums.sha256'),
    },
  ];
}

export interface InstallIo {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Extracts a zip into `targetDir`; production uses tar with a PS fallback. */
  extract: (zipPath: string, targetDir: string) => Promise<void>;
  now: () => number;
}

export interface InstallOutcome {
  version: string | null;
  binDir: string;
}

let current: FfmpegInstallState = {
  stage: 'idle',
  percent: null,
  version: null,
  error: null,
  updated_at: new Date(0).toISOString(),
};
let running = false;

export function getFfmpegInstallState(): FfmpegInstallState {
  return { ...current };
}

function setState(patch: Partial<FfmpegInstallState>, now: () => number): void {
  current = { ...current, ...patch, updated_at: new Date(now()).toISOString() };
}

/**
 * Starts the install in the background and returns the initial state. A second
 * call while one is running is a state_conflict, not a queue.
 */
export function beginFfmpegInstall(
  dataDir: string,
  onDone: (outcome: InstallOutcome) => void,
  io: Partial<InstallIo> = {},
): FfmpegInstallState {
  if (running) {
    throw new AppError(
      'state_conflict',
      'An ffmpeg install is already running.',
      'Wait for the current install to finish, then retry.',
      { stage: current.stage },
    );
  }
  running = true;
  const runtime: InstallIo = {
    fetch: io.fetch ?? ((url, init) => fetch(url, init)),
    extract: io.extract ?? extractZip,
    now: io.now ?? Date.now,
  };
  setState({ stage: 'downloading', percent: 0, version: null, error: null }, runtime.now);
  void install(dataDir, runtime, onDone);
  return getFfmpegInstallState();
}

async function install(
  dataDir: string,
  io: InstallIo,
  onDone: (outcome: InstallOutcome) => void,
): Promise<void> {
  const root = join(dataDir, 'ffmpeg');
  const zipPath = join(root, `download-${process.pid}.zip.download`);
  const staging = join(root, `.staging-${process.pid}`);
  try {
    if (process.platform !== 'win32') {
      throw installError(
        'download',
        'One-click install currently targets Windows builds only.',
        'Install ffmpeg with your package manager and point config.json at it.',
        {},
      );
    }
    mkdirSync(root, { recursive: true });
    const source = await pickSource(io);
    await downloadZip(io, source.zip, zipPath);
    setState({ stage: 'verifying', percent: null }, io.now);
    await verifyChecksum(io, source, zipPath);
    setState({ stage: 'extracting', percent: null }, io.now);
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    await io.extract(zipPath, staging);
    const ffmpegPath = findBinary(staging, 'ffmpeg');
    const ffprobePath = findBinary(staging, 'ffprobe');
    if (ffmpegPath === null || ffprobePath === null) {
      throw installError(
        'extract',
        'The archive did not contain ffmpeg and ffprobe.',
        'Download a full build from ffmpeg.org and place the binaries under <dataDir>/ffmpeg/bin.',
        { files: readdirSync(staging).slice(0, 20) },
      );
    }
    const version = readVersion(ffmpegPath);
    const binDir = join(root, 'bin');
    activate(binDir, ffmpegPath, ffprobePath, version, source.zip, io);
    setState({ stage: 'done', percent: null, version, error: null }, io.now);
    onDone({ version, binDir });
  } catch (error) {
    const info: ErrorInfo =
      error instanceof AppError
        ? error.toErrorInfo()
        : makeError(
            'ffmpeg_install_failed',
            'The ffmpeg install failed unexpectedly.',
            'Check the network and the data directory permissions, then retry.',
            { stage: 'download', reason: error instanceof Error ? error.message : String(error) },
          );
    setState({ stage: 'error', percent: null, version: null, error: info }, io.now);
  } finally {
    rmSync(zipPath, { force: true });
    rmSync(staging, { recursive: true, force: true });
    running = false;
  }
}

/** A 1-byte range probe decides which source actually answers first. */
async function pickSource(io: InstallIo): Promise<FfmpegSource> {
  const sources = defaultSources();
  const failures: string[] = [];
  const probes = await Promise.all(
    sources.map(async (source) => {
      try {
        const response = await io.fetch(source.zip, {
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
        });
        if (response.ok || response.status === 206) {
          // The probe answer is not used; release it so a server that ignored
          // Range does not stream the whole archive twice.
          void response.body?.cancel();
          return source;
        }
        failures.push(`${new URL(source.zip).host}: HTTP ${response.status}`);
      } catch (error) {
        failures.push(
          `${new URL(source.zip).host}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return null;
    }),
  );
  const usable = probes.find((source) => source !== null);
  if (!usable) {
    throw installError(
      'download',
      'No configured ffmpeg source is reachable.',
      'Check the network or proxy settings, or place ffmpeg under <dataDir>/ffmpeg/bin manually.',
      { sources: failures },
    );
  }
  return usable;
}

async function downloadZip(io: InstallIo, url: string, target: string): Promise<void> {
  let response: Response;
  try {
    response = await io.fetch(url);
  } catch (error) {
    throw installError(
      'download',
      'The ffmpeg archive could not be downloaded.',
      'Check the network and retry, or install ffmpeg manually.',
      { reason: error instanceof Error ? error.message : String(error) },
    );
  }
  if (!response.ok || response.body === null) {
    throw installError(
      'download',
      'The ffmpeg archive download failed.',
      'Retry later, or install ffmpeg manually.',
      { status: response.status },
    );
  }
  const total = Number(response.headers.get('content-length') ?? '0');
  const writer = createWriteStream(target);
  const reader = response.body.getReader();
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      received += value.byteLength;
      if (!writer.write(value)) {
        await new Promise<void>((resolve) => writer.once('drain', resolve));
      }
      setState(
        { percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null },
        io.now,
      );
    }
  } finally {
    writer.end();
    await new Promise<void>((resolve) => writer.once('close', resolve));
  }
}

async function verifyChecksum(io: InstallIo, source: FfmpegSource, zipPath: string): Promise<void> {
  let expected: string;
  try {
    const response = await io.fetch(source.checksum);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    expected = pickExpectedHash(await response.text(), source.zip);
  } catch (error) {
    rmSync(zipPath, { force: true });
    throw installError(
      'checksum',
      'The official checksum file could not be read, so the archive was discarded.',
      'Retry, or verify the download manually before placing it under <dataDir>/ffmpeg/bin.',
      { reason: error instanceof Error ? error.message : String(error) },
    );
  }
  const actual = await sha256File(zipPath);
  if (actual !== expected) {
    rmSync(zipPath, { force: true });
    throw installError(
      'checksum',
      'The downloaded archive does not match its checksum and was discarded.',
      'Retry; if it keeps failing, use a different network or install ffmpeg manually.',
      { expected, actual },
    );
  }
}

function pickExpectedHash(body: string, zipUrl: string): string {
  const name = basename(new URL(zipUrl).pathname);
  for (const line of body.split(/\r?\n/)) {
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match && (match[2] === name || match[2].endsWith(`/${name}`))) {
      return match[1].toLowerCase();
    }
  }
  const single = /^\s*([a-fA-F0-9]{64})\s*$/.exec(body);
  if (single) {
    return single[1].toLowerCase();
  }
  throw new Error(`checksum file has no entry for ${name}`);
}

async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher('sha256');
  const file = Bun.file(path);
  for await (const chunk of file.stream()) {
    hasher.update(chunk);
  }
  return hasher.digest('hex');
}

function findBinary(root: string, name: 'ffmpeg' | 'ffprobe'): string | null {
  const wanted = new Set([`${name}.exe`, name]);
  const walk = (dir: string): string | null => {
    let entries: Array<{ name: string; isFile(): boolean; isDirectory(): boolean }>;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isFile() && wanted.has(entry.name.toLowerCase())) {
        return path;
      }
      if (entry.isDirectory()) {
        const found = walk(path);
        if (found !== null) {
          return found;
        }
      }
    }
    return null;
  };
  return walk(root);
}

function readVersion(ffmpegPath: string): string | null {
  try {
    const proc = Bun.spawnSync({ cmd: [ffmpegPath, '-version'], stdout: 'pipe', stderr: 'pipe' });
    return parseFfmpegVersion(new TextDecoder().decode(proc.stdout));
  } catch {
    return null;
  }
}

/** Move into place with `.old` handoff so a running process never sees a gap. */
function activate(
  binDir: string,
  ffmpegSource: string,
  ffprobeSource: string,
  version: string | null,
  sourceUrl: string,
  io: InstallIo,
): void {
  mkdirSync(binDir, { recursive: true });
  const suffix = process.platform === 'win32' ? '.exe' : '';
  for (const [source, name] of [
    [ffmpegSource, 'ffmpeg'],
    [ffprobeSource, 'ffprobe'],
  ] as const) {
    const target = join(binDir, `${name}${suffix}`);
    const old = `${target}.old`;
    if (existsSync(old)) {
      rmSync(old, { force: true });
    }
    if (existsSync(target)) {
      renameSync(target, old);
    }
    renameSync(source, target);
    if (existsSync(old)) {
      rmSync(old, { force: true });
    }
  }
  writeFileSync(
    join(binDir, 'VERSION'),
    [
      `version: ${version ?? 'unknown'}`,
      `source: ${new URL(sourceUrl).host}`,
      `installed_at: ${new Date(io.now()).toISOString()}`,
      `bytes: ${statSync(join(binDir, `ffmpeg${suffix}`)).size}`,
    ].join('\n'),
  );
}

function installError(
  stage: 'download' | 'checksum' | 'extract' | 'activate',
  message: string,
  hint: string,
  details: Record<string, unknown> = {},
): AppError {
  return new AppError('ffmpeg_install_failed', message, hint, { stage, ...details });
}

async function extractZip(zipPath: string, targetDir: string): Promise<void> {
  const tar = Bun.spawn({
    cmd: ['tar', '-xf', zipPath, '-C', targetDir],
    stdout: 'ignore',
    stderr: 'pipe',
  });
  const code = await tar.exited;
  if (code === 0) {
    return;
  }
  const powershell = Bun.spawn({
    cmd: [
      'powershell',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${targetDir.replace(/'/g, "''")}' -Force`,
    ],
    stdout: 'ignore',
    stderr: 'pipe',
  });
  if ((await powershell.exited) !== 0) {
    throw installError(
      'extract',
      'The archive could not be extracted (tar and PowerShell both failed).',
      'Extract it manually and place ffmpeg/ffprobe under <dataDir>/ffmpeg/bin.',
      {},
    );
  }
}
