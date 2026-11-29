import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DEFAULT_CONFIG,
  type Envelope,
  type FfmpegInfo,
  genericEnvelopeSchema,
  type MediaFacts,
} from '@ffbeacon/contract';
import { createApp, type ServerContext, type ServerDeps } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { insertMedia, type MediaWrite } from '../src/server/repo/media';
import type { EventBus } from '../src/server/sse';

export const cleanups: Array<() => void> = [];

export function cleanupAll(): void {
  while (cleanups.length > 0) {
    try {
      cleanups.pop()?.();
    } catch {
      // Best effort: a Windows file may still be mapped by a BLOB response.
    }
  }
}

export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() =>
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }),
  );
  return dir;
}

export interface Harness {
  app: ReturnType<typeof createApp>;
  ctx: ServerContext;
  root: string;
}

export interface HarnessOptions {
  ffmpeg?: FfmpegInfo;
  deps?: ServerDeps;
  homeDir?: string;
  events?: EventBus;
}

export function makeHarness(options: HarnessOptions = {}): Harness {
  const root = tempDir('ffbeacon-api-');
  const webRoot = join(root, 'web');
  mkdirSync(join(webRoot, 'assets'), { recursive: true });
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>FFBeacon test</title>');

  const dbDir = join(root, 'db');
  mkdirSync(dbDir, { recursive: true });
  const db = openDatabase(join(dbDir, 'ffbeacon.db'));

  const ctx: ServerContext = {
    version: '0.2.0',
    commit: 'test-commit',
    bootId: 'boot-api-test',
    startedAt: Date.now() - 5000,
    pid: 4243,
    token: 'test-token',
    dataDir: root,
    configPath: join(root, 'config.json'),
    configWarnings: [],
    ffmpeg: options.ffmpeg ?? { path: null, version: null, ffprobe: null },
    db,
    webRoot,
    port: 7701,
    homeDir: options.homeDir,
    deps: options.deps,
    events: options.events,
    execution: structuredClone(DEFAULT_CONFIG.execution),
    documents: DEFAULT_CONFIG.documents,
  };

  cleanups.push(() => {
    try {
      db.close();
    } catch {
      // already closed
    }
  });

  return { app: createApp(ctx), ctx, root };
}

export const bearer = { Authorization: 'Bearer test-token' };

export async function readEnvelope(response: Response): Promise<Envelope<unknown>> {
  const parsed = genericEnvelopeSchema.parse(await response.json());
  return parsed as Envelope<unknown>;
}

export const sampleFacts: MediaFacts = {
  duration_ms: 2000,
  width: 1920,
  height: 1080,
  display_width: 1920,
  display_height: 1080,
  rotation: 0,
  sar: '1:1',
  dar: '16:9',
  fps: 30,
  avg_fps: 30,
  vfr: false,
  pix_fmt: 'yuv420p',
  bit_depth: 8,
  hdr: false,
  mastering_display: null,
  max_cll: null,
  color: {
    primaries: 'bt709',
    transfer: 'bt709',
    matrix: 'bt709',
    range: 'tv',
  },
  video_codec: 'h264',
  audio: [{ codec: 'aac', channels: 2, sample_rate: 48000, bitrate: 128000, language: 'eng' }],
  subtitle_count: 0,
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  bitrate: 1_000_000,
  size: 250_000,
};

export function insertTestMedia(harness: Harness, overrides: Partial<MediaWrite> = {}): MediaWrite {
  const id = overrides.id ?? `m_test_${Math.random().toString(36).slice(2, 8)}`;
  const write: MediaWrite = {
    id,
    path: join(harness.root, 'source.mp4'),
    real_path: join(harness.root, 'source.mp4'),
    size: 250_000,
    mtime_ms: 1_700_000_000_000,
    fingerprint_sha256: `fp_${id}`,
    facts: sampleFacts,
    probed_at: '2026-11-19T00:00:00.000Z',
    created_at: '2026-11-19T00:00:00.000Z',
    ...overrides,
    kind: overrides.kind ?? 'source',
  };
  insertMedia(harness.ctx.db, 1, write);
  return write;
}

export function writeTempFile(root: string, name: string, content: string): string {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}
