import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type DoctorData,
  type DoctorEncoder,
  doctorDataSchema,
  type FfmpegInfo,
} from '@ffbeacon/contract';
import {
  type CapabilitySnapshot,
  ENCODER_CATALOG,
  qualityFlags,
  REQUIRED_FILTERS,
  type VideoCodec,
} from '@ffbeacon/ffmpeg';
import { AppError } from '../../infra/errors';
import { type ProcessResult, runProcess } from '../../infra/process';

/**
 * Capability probe and cache (interface.md §5.3).
 *
 * A snapshot is only trusted after a real single-frame encode, because
 * `-encoders` lists compiled-in encoders that can still fail on this machine
 * (no GPU, missing driver, unsupported codec). Failures are report rows, not
 * service errors: `doctor` must always be able to explain itself.
 */

export const DOCTOR_TTL_MS = 24 * 60 * 60 * 1000;
/** Bumped when the probe or its parsers change: invalidates old caches. */
export const DOCTOR_PROBE_VERSION = 2;
const PROBE_TIMEOUT_MS = 15_000;
const TRIAL_TIMEOUT_MS = 15_000;

const PROBE_QUALITY: Record<VideoCodec, number> = {
  h264: 23,
  hevc: 28,
  av1: 35,
  vp9: 32,
};

export interface DoctorIo {
  run?: (cmd: string[], timeoutMs: number) => Promise<ProcessResult>;
  now?: () => number;
  platform?: string;
  arch?: string;
  statMtimeMs?: (path: string) => number;
  readFile?: (path: string) => string | null;
  writeFile?: (path: string, text: string) => void;
  ensureDir?: (path: string) => void;
  removeFile?: (path: string) => void;
}

interface DoctorRuntime {
  run: (cmd: string[], timeoutMs: number) => Promise<ProcessResult>;
  now: () => number;
  os: string;
  statMtimeMs: (path: string) => number;
  readFile: (path: string) => string | null;
  writeFile: (path: string, text: string) => void;
  ensureDir: (path: string) => void;
  removeFile: (path: string) => void;
}

function runtimeOf(io: DoctorIo = {}): DoctorRuntime {
  return {
    run: io.run ?? ((cmd, timeoutMs) => runProcess(cmd, { timeoutMs })),
    now: io.now ?? Date.now,
    os: `${io.platform ?? process.platform}-${io.arch ?? process.arch}`,
    statMtimeMs:
      io.statMtimeMs ??
      ((path) => {
        try {
          return statSync(path).mtimeMs;
        } catch {
          return 0;
        }
      }),
    readFile:
      io.readFile ??
      ((path) => {
        try {
          return readFileSync(path, 'utf8');
        } catch {
          return null;
        }
      }),
    writeFile: io.writeFile ?? ((path, text) => writeFileSync(path, text, 'utf8')),
    ensureDir: io.ensureDir ?? ((path) => mkdirSync(path, { recursive: true })),
    removeFile:
      io.removeFile ??
      ((path) => {
        try {
          unlinkSync(path);
        } catch {
          // Already gone.
        }
      }),
  };
}

export function doctorCachePath(dataDir: string): string {
  return join(dataDir, 'doctor.json');
}

export function doctorCacheKey(
  ffmpeg: { path: string; version: string | null },
  os: string,
  mtimeMs: number,
): string {
  return sha256(
    JSON.stringify({
      probe: DOCTOR_PROBE_VERSION,
      path: ffmpeg.path,
      version: ffmpeg.version,
      mtime: Math.round(mtimeMs),
      os,
    }),
  );
}

interface CacheEnvelope {
  key: string;
  data: unknown;
}

/** In-process copy so the common path does not parse JSON on every request. */
const memoryCache = new Map<string, { key: string; data: DoctorData }>();

function readCache(
  dataDir: string,
  key: string,
  nowMs: number,
  runtime: DoctorRuntime,
): DoctorData | null {
  const path = doctorCachePath(dataDir);
  const inMemory = memoryCache.get(path);
  if (inMemory && inMemory.key === key) {
    if (Date.parse(inMemory.data.expires_at) > nowMs) {
      return inMemory.data;
    }
    memoryCache.delete(path);
  }

  const text = runtime.readFile(path);
  if (text === null) {
    return null;
  }
  let envelope: CacheEnvelope;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.key !== 'string' || record.data === undefined) {
      return null;
    }
    envelope = { key: record.key, data: record.data };
  } catch {
    return null;
  }
  if (envelope.key !== key) {
    return null;
  }
  const data = doctorDataSchema.safeParse(envelope.data);
  if (!data.success || Date.parse(data.data.expires_at) <= nowMs) {
    return null;
  }
  memoryCache.set(path, { key, data: data.data });
  return data.data;
}

function writeCache(dataDir: string, key: string, data: DoctorData, runtime: DoctorRuntime): void {
  const path = doctorCachePath(dataDir);
  memoryCache.set(path, { key, data });
  try {
    runtime.ensureDir(dataDir);
    runtime.writeFile(path, JSON.stringify({ key, data } satisfies CacheEnvelope));
  } catch {
    // A read-only or full data dir must not turn a probe into a 500; this
    // process still serves the snapshot from memory.
  }
}

export interface DoctorOptions {
  refresh?: boolean;
}

/** `GET /api/doctor`: cached snapshot or a fresh probe when absent/stale. */
export async function getDoctor(
  dataDir: string,
  ffmpeg: FfmpegInfo,
  options: DoctorOptions = {},
  io: DoctorIo = {},
): Promise<DoctorData> {
  const runtime = runtimeOf(io);
  if (ffmpeg.path === null) {
    throw new AppError(
      'ffmpeg_missing',
      'ffmpeg was not found, so capabilities cannot be probed.',
      'Install ffmpeg, put it under ./bin, or set ffmpeg.path in config.json.',
      {},
    );
  }
  const mtimeMs = runtime.statMtimeMs(ffmpeg.path);
  const key = doctorCacheKey({ ...ffmpeg, path: ffmpeg.path }, runtime.os, mtimeMs);
  const nowMs = runtime.now();

  if (!options.refresh) {
    const cached = readCache(dataDir, key, nowMs, runtime);
    if (cached !== null) {
      return { ...cached, cached: true };
    }
  }

  const encoders = await probeEncoders(ffmpeg.path, runtime);
  const filters = await probeFilters(ffmpeg.path, runtime);
  const hwaccels = parseHwaccels(await runList(ffmpeg.path, '-hwaccels', runtime));
  const digest = capabilityDigest(ffmpeg.version, runtime.os, encoders, filters, hwaccels);
  const data: DoctorData = {
    ffmpeg: { path: ffmpeg.path, version: ffmpeg.version },
    os: runtime.os,
    capability_digest: digest,
    verified_at: new Date(nowMs).toISOString(),
    expires_at: new Date(nowMs + DOCTOR_TTL_MS).toISOString(),
    cached: false,
    hwaccels,
    encoders,
    filters,
  };
  writeCache(dataDir, key, data, runtime);
  return data;
}

/**
 * The compiler gate. Returns null when no cache exists, is stale, or belongs
 * to a different ffmpeg, so callers fall back to software-only verification.
 */
export function loadCapabilitySnapshot(
  dataDir: string,
  ffmpeg: FfmpegInfo,
  io: DoctorIo = {},
): CapabilitySnapshot | null {
  if (ffmpeg.path === null) {
    return null;
  }
  const runtime = runtimeOf(io);
  const key = doctorCacheKey(
    { ...ffmpeg, path: ffmpeg.path },
    runtime.os,
    runtime.statMtimeMs(ffmpeg.path),
  );
  const cached = readCache(dataDir, key, runtime.now(), runtime);
  if (cached === null) {
    return null;
  }
  return {
    digest: cached.capability_digest,
    encoders: Object.fromEntries(cached.encoders.map((row) => [row.name, row.verified])),
    filters: Object.fromEntries(cached.filters.map((row) => [row.name, row.present])),
  };
}

async function probeEncoders(ffmpegPath: string, runtime: DoctorRuntime): Promise<DoctorEncoder[]> {
  const encoders = parseEncoders(await runList(ffmpegPath, '-encoders', runtime));
  const rows: DoctorEncoder[] = [];

  for (const candidate of ENCODER_CATALOG) {
    const present = encoders.has(candidate.name);
    if (!present) {
      rows.push({
        name: candidate.name,
        codec: candidate.codec,
        hwaccel: candidate.hwaccel,
        present: false,
        verified: false,
        quality_option: candidate.qualityOption,
        quality_range: candidate.qualityRange,
        speed_map: candidate.speed,
        containers: [...candidate.containers],
        error: 'not present in this ffmpeg build',
      });
      continue;
    }
    const outcome = await verifyEncoder(ffmpegPath, candidate.name, candidate.codec, runtime);
    rows.push({
      name: candidate.name,
      codec: candidate.codec,
      hwaccel: candidate.hwaccel,
      present: true,
      verified: outcome.verified,
      quality_option: candidate.qualityOption,
      quality_range: candidate.qualityRange,
      speed_map: candidate.speed,
      containers: [...candidate.containers],
      error: outcome.error,
    });
  }
  return rows;
}

async function verifyEncoder(
  ffmpegPath: string,
  encoder: string,
  codec: VideoCodec,
  runtime: DoctorRuntime,
): Promise<{ verified: boolean; error: string | null }> {
  const candidate = ENCODER_CATALOG.find((row) => row.name === encoder);
  if (!candidate) {
    return { verified: false, error: 'not in the encoder catalog' };
  }
  // The OS temp dir keeps probe leftovers out of the data-dir quota.
  const output = join(tmpdir(), `ffbeacon-doctor-${runtime.now()}-${randomId()}.mkv`);
  const quality = qualityFlags(candidate, PROBE_QUALITY[codec]).flags;
  const result = await runtime.run(
    [
      ffmpegPath,
      '-hide_banner',
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=64x64:r=1:d=1',
      '-frames:v',
      '1',
      '-an',
      '-c:v',
      encoder,
      ...quality,
      '-f',
      'matroska',
      output,
    ],
    TRIAL_TIMEOUT_MS,
  );
  runtime.removeFile(output);
  if (result.timedOut) {
    return { verified: false, error: `verification timed out after ${TRIAL_TIMEOUT_MS / 1000}s` };
  }
  if (result.spawnError !== null) {
    return { verified: false, error: shorten(result.spawnError) };
  }
  if (result.exitCode !== 0) {
    const reason = lastLine(result.stderrTail);
    return {
      verified: false,
      error: reason || `encoder exited with code ${result.exitCode}`,
    };
  }
  return { verified: true, error: null };
}

async function probeFilters(
  ffmpegPath: string,
  runtime: DoctorRuntime,
): Promise<Array<{ name: string; present: boolean }>> {
  const filters = parseFilters(await runList(ffmpegPath, '-filters', runtime));
  return REQUIRED_FILTERS.map((name) => ({ name, present: filters.has(name) }));
}

async function runList(ffmpegPath: string, flag: string, runtime: DoctorRuntime): Promise<string> {
  const result = await runtime.run([ffmpegPath, '-hide_banner', flag], PROBE_TIMEOUT_MS);
  if (result.exitCode !== 0 || result.timedOut) {
    throw new AppError(
      'ffmpeg_unsupported',
      `ffmpeg could not be asked for its ${flag.slice(1)} list.`,
      'Check that the configured ffmpeg path is a working build, then run doctor again.',
      {
        flag,
        timed_out: result.timedOut,
        exit_code: result.exitCode,
        stderr_tail: shorten(result.stderrTail),
      },
    );
  }
  return new TextDecoder().decode(result.stdout);
}

/** ` V....D libx264 ...` — six capability characters, then the encoder name. */
export function parseEncoders(text: string): Set<string> {
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) {
      continue;
    }
    if (/^[VAS][A-Z.]{5}$/.test(parts[0] as string) && isCodecName(parts[1] as string)) {
      names.add(parts[1] as string);
    }
  }
  return names;
}

/**
 * ` .. scale  V->V ...` or ` TS overlay ...` — two or three timeline flags,
 * then the name. Newer ffmpeg builds dropped one flag column; the legend lines
 * (`T.. = Timeline support`) have `=` instead of a name and are skipped.
 */
export function parseFilters(text: string): Set<string> {
  const names = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) {
      continue;
    }
    if (/^[TSC.]{2,3}$/.test(parts[0] as string) && isCodecName(parts[1] as string)) {
      names.add(parts[1] as string);
    }
  }
  return names;
}

function isCodecName(token: string): boolean {
  return /^[A-Za-z0-9_-]+$/.test(token);
}

/** `Hardware acceleration methods:` followed by one bare name per line. */
export function parseHwaccels(text: string): string[] {
  const names: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const name = line.trim();
    if (name.length === 0 || name.endsWith(':') || /\s/.test(name)) {
      continue;
    }
    if (/^[a-z0-9_]+$/i.test(name)) {
      names.push(name);
    }
  }
  return names;
}

function capabilityDigest(
  version: string | null,
  os: string,
  encoders: readonly DoctorEncoder[],
  filters: ReadonlyArray<{ name: string; present: boolean }>,
  hwaccels: readonly string[],
): string {
  return sha256(
    JSON.stringify({
      probe: DOCTOR_PROBE_VERSION,
      ffmpeg_version: version,
      os,
      encoders: encoders.map((row) => ({
        name: row.name,
        present: row.present,
        verified: row.verified,
      })),
      filters: filters.map((row) => ({ name: row.name, present: row.present })),
      hwaccels: [...hwaccels].sort(),
    }),
  );
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function lastLine(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.at(-1) ?? '';
}

function shorten(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length <= 280 ? collapsed : `${collapsed.slice(0, 277)}...`;
}

function randomId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 8);
}
