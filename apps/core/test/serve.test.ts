import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_CONFIG,
  errorEnvelope,
  makeError,
  okEnvelope,
  type PublicInfoData,
  publicInfoSchema,
  type ServerFile,
  serverFileSchema,
} from '@ffbeacon/contract';
import { dataPaths } from '../src/server/paths';
import { probeExisting } from '../src/server/serve';
import { writeServerFile } from '../src/server/server-json';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ffbeacon-serve-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function serverFile(overrides: Partial<ServerFile> = {}): ServerFile {
  return serverFileSchema.parse({
    schema: 1,
    port: 7701,
    token: 'live-token',
    pid: 4242,
    boot_id: 'boot-live',
    started_at: '2026-11-19T00:00:00.000Z',
    version: '0.2.0',
    params_contract: 1,
    ...overrides,
  });
}

function publicInfo(overrides: { pid?: number; bootId?: string } = {}): PublicInfoData {
  return publicInfoSchema.parse({
    version: '0.2.0',
    schema: 1,
    params_contract: 1,
    web_assets: true,
    server: {
      url: 'http://127.0.0.1:7701',
      port: 7701,
      pid: overrides.pid ?? 4242,
      boot_id: overrides.bootId ?? 'boot-live',
      uptime: 12,
    },
    counts: { drafts: 0, queued: 0, running: 0 },
    ffmpeg: { present: false, version: null },
    config: { warnings: [], documents: DEFAULT_CONFIG.documents },
  });
}

describe('single instance probe', () => {
  test('accepts /api/info when boot_id and pid match server.json', async () => {
    const dir = tempDataDir();
    const paths = dataPaths(dir);
    writeServerFile(paths.serverFile, serverFile());
    const urls: string[] = [];

    const existing = await probeExisting(paths, async (url) => {
      urls.push(url);
      return okEnvelope(publicInfo());
    });

    expect(existing).not.toBeNull();
    expect(existing?.info.server.boot_id).toBe('boot-live');
    expect(existing?.serverFile.pid).toBe(4242);
    // Probing must use the public shape, so it works without a token.
    expect(urls).toEqual(['http://127.0.0.1:7701/api/info']);
  });

  test('treats a boot_id mismatch as stale', async () => {
    const dir = tempDataDir();
    const paths = dataPaths(dir);
    writeServerFile(paths.serverFile, serverFile());

    const existing = await probeExisting(paths, async () =>
      okEnvelope(publicInfo({ bootId: 'dead-boot' })),
    );
    expect(existing).toBeNull();
  });

  test('treats a pid mismatch as stale', async () => {
    const dir = tempDataDir();
    const paths = dataPaths(dir);
    writeServerFile(paths.serverFile, serverFile());

    const existing = await probeExisting(paths, async () =>
      okEnvelope(publicInfo({ pid: 999_999 })),
    );
    expect(existing).toBeNull();
  });

  test('treats an error envelope or a failed fetch as stale', async () => {
    const dir = tempDataDir();
    const paths = dataPaths(dir);
    writeServerFile(paths.serverFile, serverFile());

    const errored = await probeExisting(paths, async () =>
      errorEnvelope(makeError('unknown', 'boom', 'retry')),
    );
    expect(errored).toBeNull();

    const unreachable = await probeExisting(paths, async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(unreachable).toBeNull();
  });

  test('returns null when server.json is missing', async () => {
    const dir = tempDataDir();
    expect(await probeExisting(dataPaths(dir), async () => okEnvelope(publicInfo()))).toBeNull();
  });
});
