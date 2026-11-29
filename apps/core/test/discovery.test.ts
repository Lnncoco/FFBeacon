import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_CONFIG,
  ENVELOPE_SCHEMA_VERSION,
  PARAMS_CONTRACT,
  type PublicInfoData,
  publicInfoSchema,
  type ServerFile,
  serverFileSchema,
} from '@ffbeacon/contract';
import {
  candidateDataDirs,
  discoverServer,
  resolveServer,
  type ServerProbe,
} from '../src/cli/client';
import { dataPaths } from '../src/server/paths';
import { writeServerFile } from '../src/server/server-json';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ffbeacon-discovery-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function serverFile(port: number, token: string, identity = { pid: 1234, bootId: `boot-${port}` }) {
  return serverFileSchema.parse({
    schema: 1,
    port,
    token,
    pid: identity.pid,
    boot_id: identity.bootId,
    started_at: '2026-11-19T00:00:00.000Z',
    version: '0.2.0',
    params_contract: 1,
  }) satisfies ServerFile;
}

function writeServerJson(dir: string, file: ServerFile): void {
  mkdirSync(dir, { recursive: true });
  writeServerFile(dataPaths(dir).serverFile, file);
}

function liveInfo(port: number, identity = { pid: 1234, bootId: `boot-${port}` }): PublicInfoData {
  return publicInfoSchema.parse({
    version: '0.2.0',
    schema: ENVELOPE_SCHEMA_VERSION,
    params_contract: PARAMS_CONTRACT,
    web_assets: true,
    server: {
      url: `http://127.0.0.1:${port}`,
      port,
      pid: identity.pid,
      boot_id: identity.bootId,
      uptime: 5,
    },
    counts: { drafts: 0, queued: 0, running: 0 },
    ffmpeg: { present: true, version: '7.1' },
    config: { warnings: [], documents: DEFAULT_CONFIG.documents },
  });
}

/** Only the URLs listed as live answer the probe; everything else is down. */
function prober(live: Record<string, PublicInfoData>): ServerProbe {
  return async (url) => live[url] ?? null;
}

interface Layout {
  root: string;
  execDir: string;
  home: string;
  portableData: string;
  defaultData: string;
}

function layout(): Layout {
  const root = tempRoot();
  const execDir = join(root, 'exe');
  const home = join(root, 'home');
  mkdirSync(execDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  return {
    root,
    execDir,
    home,
    portableData: join(execDir, 'data'),
    defaultData: join(home, 'AppData', 'Local', 'FFBeacon'),
  };
}

function markPortable(l: Layout): void {
  writeFileSync(join(l.execDir, 'portable.marker'), '');
}

const win32 = 'win32' as const;

describe('CLI server discovery (static lookup)', () => {
  test('lists server.json candidates in data-dir priority order', () => {
    const l = layout();
    writeServerJson(l.defaultData, serverFile(7701, 'default-token'));
    writeServerJson(l.portableData, serverFile(7801, 'portable-token'));

    const discovery = discoverServer({
      env: {},
      platform: win32,
      home: l.home,
      execDir: l.execDir,
    });

    expect(discovery.envUrl).toBeNull();
    expect(discovery.candidates.map((candidate) => candidate.url)).toEqual([
      'http://127.0.0.1:7701',
      'http://127.0.0.1:7801',
    ]);
  });

  test('candidate data dirs cover both locations in priority order', () => {
    const l = layout();
    const plain = candidateDataDirs({
      env: {},
      platform: win32,
      home: l.home,
      execDir: l.execDir,
    });
    expect(plain).toEqual([l.defaultData, l.portableData]);

    const forced = candidateDataDirs({
      env: {},
      platform: win32,
      home: l.home,
      execDir: l.execDir,
      portable: true,
    });
    expect(forced).toEqual([l.portableData, l.defaultData]);

    markPortable(l);
    const marked = candidateDataDirs({
      env: {},
      platform: win32,
      home: l.home,
      execDir: l.execDir,
    });
    expect(marked).toEqual([l.portableData]);
  });
});

describe('CLI server resolution (liveness probe)', () => {
  test('skips a stale default server.json and adopts the live portable instance', async () => {
    const l = layout();
    writeServerJson(
      l.defaultData,
      serverFile(7901, 'stale-token', { pid: 1111, bootId: 'boot-stale' }),
    );
    writeServerJson(
      l.portableData,
      serverFile(62373, 'portable-token', { pid: 4242, bootId: 'boot-portable' }),
    );

    const resolution = await resolveServer(
      { env: {}, platform: win32, home: l.home, execDir: l.execDir },
      prober({ 'http://127.0.0.1:62373': liveInfo(62373, { pid: 4242, bootId: 'boot-portable' }) }),
    );

    expect(resolution.status).toBe('found');
    if (resolution.status !== 'found') {
      return;
    }
    expect(resolution.server.url).toBe('http://127.0.0.1:62373');
    expect(resolution.server.token).toBe('portable-token');
    expect(resolution.server.source).toBe('server.json');
  });

  test('does not adopt a live service whose boot_id or pid does not match', async () => {
    const l = layout();
    writeServerJson(
      l.defaultData,
      serverFile(7701, 'stale-token', { pid: 1111, bootId: 'boot-old' }),
    );

    const mismatched = await resolveServer(
      { env: {}, platform: win32, home: l.home, execDir: l.execDir },
      prober({ 'http://127.0.0.1:7701': liveInfo(7701, { pid: 4242, bootId: 'boot-new' }) }),
    );

    // A live service answered but no file describes it: no token is sent.
    expect(mismatched.status).toBe('unauthorized');
    if (mismatched.status !== 'unauthorized') {
      return;
    }
    expect(mismatched.url).toBe('http://127.0.0.1:7701');
    expect(mismatched.source).toBe('server.json');
    expect(JSON.stringify(mismatched)).not.toContain('stale-token');
  });

  test('reports server_unreachable with candidate details when every candidate is stale', async () => {
    const l = layout();
    writeServerJson(l.defaultData, serverFile(7701, 'default-token'));
    writeServerJson(l.portableData, serverFile(7801, 'portable-token'));

    const resolution = await resolveServer(
      { env: {}, platform: win32, home: l.home, execDir: l.execDir },
      prober({}),
    );

    expect(resolution.status).toBe('unreachable');
    if (resolution.status !== 'unreachable') {
      return;
    }
    expect(resolution.candidates).toEqual([
      { url: 'http://127.0.0.1:7701', pid: 1234, boot_id: 'boot-7701' },
      { url: 'http://127.0.0.1:7801', pid: 1234, boot_id: 'boot-7801' },
    ]);
    const serialized = JSON.stringify(resolution);
    expect(serialized).not.toContain('default-token');
    expect(serialized).not.toContain('portable-token');
  });

  test('FFBEACON_SERVER resolves the token from the matching server.json', async () => {
    const l = layout();
    writeServerJson(l.portableData, serverFile(7801, 'portable-token'));

    const resolution = await resolveServer(
      {
        env: { FFBEACON_SERVER: '127.0.0.1:7801' },
        platform: win32,
        home: l.home,
        execDir: l.execDir,
      },
      prober({ 'http://127.0.0.1:7801': liveInfo(7801) }),
    );

    expect(resolution.status).toBe('found');
    if (resolution.status !== 'found') {
      return;
    }
    expect(resolution.server.source).toBe('env');
    expect(resolution.server.url).toBe('http://127.0.0.1:7801');
    expect(resolution.server.token).toBe('portable-token');
  });

  test('a live FFBEACON_SERVER URL without a matching server.json is unauthorized', async () => {
    const l = layout();
    writeServerJson(
      l.portableData,
      serverFile(7801, 'portable-token', { pid: 7777, bootId: 'boot-other' }),
    );

    const resolution = await resolveServer(
      {
        env: { FFBEACON_SERVER: '127.0.0.1:9999' },
        platform: win32,
        home: l.home,
        execDir: l.execDir,
      },
      prober({ 'http://127.0.0.1:9999': liveInfo(9999) }),
    );

    expect(resolution.status).toBe('unauthorized');
    if (resolution.status !== 'unauthorized') {
      return;
    }
    expect(resolution.url).toBe('http://127.0.0.1:9999');
    expect(resolution.source).toBe('env');
    expect(JSON.stringify(resolution)).not.toContain('portable-token');
  });

  test('an unreachable FFBEACON_SERVER URL is server_unreachable', async () => {
    const l = layout();
    writeServerJson(l.portableData, serverFile(7801, 'portable-token'));

    const resolution = await resolveServer(
      {
        env: { FFBEACON_SERVER: 'http://127.0.0.1:1' },
        platform: win32,
        home: l.home,
        execDir: l.execDir,
      },
      prober({}),
    );

    expect(resolution.status).toBe('unreachable');
    if (resolution.status !== 'unreachable') {
      return;
    }
    expect(resolution.url).toBe('http://127.0.0.1:1');
    expect(resolution.candidates).toHaveLength(1);
  });

  test('falls back to the default port and reports unauthorized when it is live', async () => {
    const l = layout();
    const resolution = await resolveServer(
      { env: {}, platform: win32, home: l.home, execDir: l.execDir },
      prober({ 'http://127.0.0.1:7701': liveInfo(7701) }),
    );

    expect(resolution.status).toBe('unauthorized');
    if (resolution.status !== 'unauthorized') {
      return;
    }
    expect(resolution.source).toBe('default');
    expect(resolution.url).toBe('http://127.0.0.1:7701');
  });

  test('falls back to the default port when nothing is running', async () => {
    const l = layout();
    const resolution = await resolveServer(
      { env: {}, platform: win32, home: l.home, execDir: l.execDir },
      prober({}),
    );

    expect(resolution.status).toBe('unreachable');
    if (resolution.status !== 'unreachable') {
      return;
    }
    expect(resolution.url).toBe('http://127.0.0.1:7701');
    expect(resolution.candidates).toEqual([]);
  });
});
