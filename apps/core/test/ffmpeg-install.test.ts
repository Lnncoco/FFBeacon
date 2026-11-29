import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FfmpegInstallState } from '@ffbeacon/contract';
import {
  beginFfmpegInstall,
  getFfmpegInstallState,
  type InstallIo,
} from '../src/server/service/ffmpeg-install';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ffbeacon-install-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const zipBytes = new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4]);

function sha256(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(bytes);
  return hasher.digest('hex');
}

function fakeIo(options: { checksum?: string } = {}): InstallIo {
  return {
    fetch: async (url, init) => {
      if (init?.headers !== undefined && 'Range' in (init.headers as Record<string, string>)) {
        return new Response(new Uint8Array(1), { status: 206 });
      }
      if (url.endsWith('.zip')) {
        return new Response(zipBytes, {
          headers: { 'content-length': String(zipBytes.byteLength) },
        });
      }
      return new Response(
        `${options.checksum ?? sha256(zipBytes)}  ffmpeg-release-essentials.zip\n`,
      );
    },
    extract: async (_zipPath, staging) => {
      const bin = join(staging, 'ffmpeg-essentials', 'bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(bin, 'ffmpeg.exe'), 'stub');
      writeFileSync(join(bin, 'ffprobe.exe'), 'stub');
    },
    now: () => Date.now(),
  };
}

async function waitForSettled(): Promise<FfmpegInstallState> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const state = getFfmpegInstallState();
    if (state.stage === 'done' || state.stage === 'error') {
      return state;
    }
    await Bun.sleep(10);
  }
  throw new Error('install did not settle');
}

describe('one-click ffmpeg install (docs/spec.md §5.8)', () => {
  test('downloads, verifies and activates into <dataDir>/ffmpeg/bin', async () => {
    const dataDir = tempDir();
    const outcome: Array<{ version: string | null }> = [];
    beginFfmpegInstall(dataDir, (value) => outcome.push(value), fakeIo());
    const state = await waitForSettled();
    expect(state.stage).toBe('done');
    expect(state.error).toBeNull();
    expect(outcome).toHaveLength(1);

    const bin = join(dataDir, 'ffmpeg', 'bin');
    expect(existsSync(join(bin, 'ffmpeg.exe'))).toBe(true);
    expect(existsSync(join(bin, 'ffprobe.exe'))).toBe(true);
    expect(existsSync(join(bin, 'VERSION'))).toBe(true);
    expect(existsSync(join(dataDir, 'ffmpeg', `download-${process.pid}.zip.download`))).toBe(false);
  });

  test('a checksum mismatch discards the archive and reports stage=checksum', async () => {
    const dataDir = tempDir();
    beginFfmpegInstall(dataDir, () => {}, fakeIo({ checksum: '0'.repeat(64) }));
    const state = await waitForSettled();
    expect(state.stage).toBe('error');
    expect(state.error?.code).toBe('ffmpeg_install_failed');
    expect(state.error?.details.stage).toBe('checksum');
    expect(existsSync(join(dataDir, 'ffmpeg', 'bin', 'ffmpeg.exe'))).toBe(false);
  });
});
