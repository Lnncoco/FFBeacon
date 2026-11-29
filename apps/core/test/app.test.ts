import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DEFAULT_CONFIG,
  type FfmpegInfo,
  genericEnvelopeSchema,
  infoDataSchema,
  MCP_TOOL_NAMES,
  PARAMS_CONTRACT,
  publicInfoSchema,
} from '@ffbeacon/contract';
import { createApp, type ServerContext } from '../src/server/app';
import { openDatabase, withWriteTx } from '../src/server/db';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

interface Harness {
  app: ReturnType<typeof createApp>;
  ctx: ServerContext;
  root: string;
}

function harness(
  ffmpeg: FfmpegInfo = { path: null, version: null, ffprobe: null },
  extraFiles: Record<string, string> = {},
): Harness {
  const root = mkdtempSync(join(tmpdir(), 'ffbeacon-app-'));
  const webRoot = join(root, 'web');
  mkdirSync(join(webRoot, 'assets'), { recursive: true });
  writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>FFBeacon test</title>');
  writeFileSync(join(webRoot, 'assets', 'app.js'), 'console.log("test");');
  for (const [relative, content] of Object.entries(extraFiles)) {
    const file = join(webRoot, relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  const dbDir = join(root, 'db');
  mkdirSync(dbDir, { recursive: true });
  const db = openDatabase(join(dbDir, 'ffbeacon.db'));

  const ctx: ServerContext = {
    version: '0.2.0',
    commit: 'test-commit',
    bootId: 'boot-test',
    startedAt: Date.now() - 5000,
    pid: 4242,
    token: 'test-token',
    dataDir: root,
    configPath: join(root, 'config.json'),
    configWarnings: [],
    ffmpeg,
    db,
    webRoot,
    port: 7701,
    execution: DEFAULT_CONFIG.execution,
    documents: DEFAULT_CONFIG.documents,
  };

  cleanups.push(() => {
    try {
      db.close();
    } catch {
      // already closed
    }
    rmSync(root, { recursive: true, force: true });
  });

  return { app: createApp(ctx), ctx, root };
}

const bearer = { Authorization: 'Bearer test-token' };

async function envelope(response: Response) {
  const parsed = genericEnvelopeSchema.parse(await response.json());
  return parsed;
}

describe('no web assets (docs/spec.md §2.1)', () => {
  test('serves a placeholder instead of blocking the API', async () => {
    const { app, ctx } = harness();
    rmSync(join(ctx.webRoot, 'index.html'));

    const page = await app.request('/');
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    const html = await page.text();
    expect(html).toContain('FFBeacon 服务已启动');
    expect(html).toContain('web_assets: false');

    const info = (await envelope(await app.request('/api/info'))).data as {
      web_assets?: boolean;
    };
    expect(info.web_assets).toBe(false);
  });
});

describe('one-click ffmpeg install (docs/spec.md §5.8)', () => {
  test('is human-only: a Bearer token is refused', async () => {
    const { app } = harness();
    const response = await app.request('/api/ffmpeg/install', {
      method: 'POST',
      headers: { ...bearer, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe('human_only');
  });

  test('state is readable with a Bearer token', async () => {
    const { app } = harness();
    const response = await app.request('/api/ffmpeg/install', { headers: bearer });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data?: { stage?: string; percent?: number | null };
    };
    expect(['idle', 'done']).toContain(body.data?.stage ?? '');
  });
});

describe('MCP endpoint (docs/plan.md M5)', () => {
  async function mcp(
    app: ReturnType<typeof createApp>,
    body: unknown,
    sessionId?: string,
  ): Promise<Response> {
    return app.request('/mcp', {
      method: 'POST',
      headers: {
        ...bearer,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(sessionId === undefined ? {} : { 'mcp-session-id': sessionId }),
      },
      body: JSON.stringify(body),
    });
  }

  test('initializes, lists the registry and answers a schema call without the human gate', async () => {
    const { app, ctx } = harness();
    const init = await mcp(app, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0' },
      },
    });
    expect(init.status).toBe(200);
    const sessionId = init.headers.get('mcp-session-id');
    expect(sessionId).toBeTruthy();

    const initialized = await mcp(
      app,
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      sessionId ?? undefined,
    );
    expect([200, 202]).toContain(initialized.status);

    const list = await mcp(app, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, sessionId ?? '');
    const listBody = (await list.json()) as { result?: { tools?: Array<{ name: string }> } };
    const names = (listBody.result?.tools ?? []).map((tool) => tool.name).sort();
    expect(names).toEqual([...MCP_TOOL_NAMES].sort());

    const call = await mcp(
      app,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'schema', arguments: {} },
      },
      sessionId ?? '',
    );
    const callBody = (await call.json()) as {
      result?: { isError?: boolean; structuredContent?: { commands?: unknown[] } };
    };
    expect(callBody.result?.isError ?? false).toBe(false);
    expect(callBody.result?.structuredContent?.commands?.length ?? 0).toBeGreaterThan(10);

    const audit = readFileSync(join(ctx.dataDir, 'logs', 'mcp-audit.log'), 'utf8')
      .trim()
      .split('\n');
    const last = JSON.parse(audit.at(-1) ?? '{}') as { tool?: string; client?: string };
    expect(last.tool).toBe('schema');
    expect(last.client).toBe('test-client');
  });

  test('an authorized UI cookie cannot call MCP (Bearer only)', async () => {
    const { app } = harness();
    const page = await app.request('/');
    const cookie = page.headers.get('set-cookie')?.split(';')[0] ?? '';
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: {
        cookie,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(response.status).toBe(401);
  });

  test('a Bearer-less request is unauthorized', async () => {
    const { app } = harness();
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    expect(response.status).toBe(401);
  });
});

describe('GET /api/info (public shape)', () => {
  test('is public and carries no local paths', async () => {
    const { app } = harness();
    const response = await app.request('/api/info');
    expect(response.status).toBe(200);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');

    const body = await envelope(response);
    expect(body.ok).toBe(true);
    const info = publicInfoSchema.parse(body.data);
    expect(info.version).toBe('0.2.0');
    expect(info.schema).toBe(1);
    expect(info.params_contract).toBe(PARAMS_CONTRACT);
    expect(info.server.port).toBe(7701);
    expect(info.server.pid).toBe(4242);
    expect(info.server.boot_id).toBe('boot-test');
    expect(info.counts).toEqual({ drafts: 0, queued: 0, running: 0 });
    expect(info.ffmpeg).toEqual({ present: false, version: null });
    expect(info.config.warnings).toEqual([]);
    expect(info.config.documents).toEqual(DEFAULT_CONFIG.documents);
    expect(body.warnings.map((warning) => warning.code)).toContain('ffmpeg_missing');

    const raw = body.data as Record<string, unknown>;
    expect(Object.keys(raw).sort()).toEqual([
      'commit',
      'config',
      'counts',
      'ffmpeg',
      'params_contract',
      'schema',
      'server',
      'version',
      'web_assets',
    ]);
    expect(raw).not.toHaveProperty('data_dir');
    expect(raw).not.toHaveProperty('seq');
    const serialized = JSON.stringify(raw);
    expect(serialized).not.toContain('config.json');
    expect(serialized).not.toContain('ffmpeg.exe');
  });

  test('reflects ffmpeg presence without exposing its path', async () => {
    const { app, ctx } = harness({
      path: 'C:\\bin\\ffmpeg.exe',
      version: '7.1',
      ffprobe: 'C:\\bin\\ffprobe.exe',
    });
    withWriteTx(ctx.db, () => undefined);

    const body = await envelope(await app.request('/api/info'));
    const info = publicInfoSchema.parse(body.data);
    expect(info.ffmpeg).toEqual({ present: true, version: '7.1' });
    expect(body.warnings).toEqual([]);
    expect(JSON.stringify(body.data)).not.toContain('C:\\\\bin');
  });

  test('rejects a foreign Origin even though the payload is public', async () => {
    const { app } = harness();
    const response = await app.request('/api/info', {
      headers: { Origin: 'http://evil.example' },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await envelope(response)).error?.code).toBe('unauthorized');
  });

  test('accepts the matching loopback Origin', async () => {
    const { app } = harness();
    const response = await app.request('/api/info', {
      headers: { Origin: 'http://127.0.0.1:7701' },
    });
    expect(response.status).toBe(200);
  });
});

describe('Origin/Host guard (interface.md §4.3)', () => {
  test('a foreign Origin is 403 even with a valid Bearer token', async () => {
    const { app } = harness();
    const response = await app.request('/api/tasks', {
      headers: { ...bearer, Origin: 'http://evil.example' },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await envelope(response)).error).toMatchObject({ code: 'unauthorized' });
  });

  test('another loopback port is a different origin and is rejected', async () => {
    const { app } = harness();
    const response = await app.request('/api/tasks', {
      headers: { ...bearer, Origin: 'http://127.0.0.1:9999' },
    });
    expect(response.status).toBe(403);
    expect((await envelope(response)).error?.code).toBe('unauthorized');
  });

  test('a foreign Host is rejected even without an Origin', async () => {
    const { app } = harness();
    const response = await app.request('/api/tasks', {
      headers: { ...bearer, Host: 'evil.example' },
    });
    expect(response.status).toBe(403);
    expect((await envelope(response)).error?.code).toBe('unauthorized');
  });

  test('an allowed loopback Host with no Origin reaches the handler', async () => {
    const { app } = harness();
    for (const host of ['127.0.0.1:7701', 'localhost:7701']) {
      const response = await app.request('/api/tasks', { headers: { ...bearer, Host: host } });
      expect(response.status).toBe(200);
      expect((await envelope(response)).ok).toBe(true);
    }
    const direct = await app.request('/api/tasks', { headers: bearer });
    expect(direct.status).toBe(200);
  });
});

describe('GET /api/info?full=1 (authenticated detail)', () => {
  test('requires a credential', async () => {
    const { app } = harness();
    const denied = await app.request('/api/info?full=1');
    expect(denied.status).toBe(401);
    expect((await envelope(denied)).error?.code).toBe('unauthorized');

    const wrong = await app.request('/api/info?full=1', {
      headers: { Authorization: 'Bearer nope' },
    });
    expect(wrong.status).toBe(401);
  });

  test('returns the CLI shape with Bearer', async () => {
    const { app, ctx } = harness({
      path: 'C:\\bin\\ffmpeg.exe',
      version: '7.1',
      ffprobe: 'C:\\bin\\ffprobe.exe',
    });
    withWriteTx(ctx.db, () => undefined);

    const response = await app.request('/api/info?full=1', { headers: bearer });
    expect(response.status).toBe(200);
    const info = infoDataSchema.parse((await envelope(response)).data);
    expect(info.seq).toBe(1);
    expect(info.ffmpeg.path).toBe('C:\\bin\\ffmpeg.exe');
    expect(info.ffmpeg.ffprobe).toBe('C:\\bin\\ffprobe.exe');
    expect(info.config.path.endsWith('config.json')).toBe(true);
    expect(info.config.documents).toEqual(DEFAULT_CONFIG.documents);
    expect(info.data_dir).toBe(ctx.dataDir);
  });

  test('accepts the UI session cookie', async () => {
    const { app } = harness();
    const response = await app.request('/api/info?full=1', {
      headers: { Cookie: 'ffbeacon_session=test-token' },
    });
    expect(response.status).toBe(200);
    infoDataSchema.parse((await envelope(response)).data);
  });

  test('anything other than full=1 stays on the public shape', async () => {
    const { app } = harness();
    const response = await app.request('/api/info?full=true');
    expect(response.status).toBe(200);
    const body = await envelope(response);
    expect(body.data).not.toHaveProperty('data_dir');
  });
});

describe('removed REST surface', () => {
  test('/api/schema is gone', async () => {
    const { app } = harness();
    const response = await app.request('/api/schema', { headers: bearer });
    expect(response.status).toBe(404);
    expect((await envelope(response)).error?.code).toBe('not_found');
  });

  test('/api/schema without a token is unknown, not a gateway to auth', async () => {
    const { app } = harness();
    const response = await app.request('/api/schema');
    // Auth is attached to registered routes only; a path no handler could read
    // is the same 404 envelope with or without credentials.
    expect(response.status).toBe(404);
    expect((await envelope(response)).error?.code).toBe('not_found');
  });
});

describe('/api boundary', () => {
  test('`/api` and its trailing-slash forms are 404 envelopes, not the SPA', async () => {
    const { app } = harness();
    for (const path of ['/api', '/api/', '/api/info/', '/api/info/?full=1']) {
      const response = await app.request(path);
      expect(response.status).toBe(404);
      expect(response.headers.get('content-type') ?? '').toContain('application/json');
      expect((await envelope(response)).error?.code).toBe('not_found');
    }
  });

  test('a trailing slash never turns into an auth challenge', async () => {
    const { app } = harness();
    // Credentials change nothing: `/api/info/` matches no route.
    const response = await app.request('/api/info/', { headers: bearer });
    expect(response.status).toBe(404);
    expect((await envelope(response)).error?.code).toBe('not_found');
  });
});

describe('static assets and fallback', () => {
  test('serves index.html for unknown SPA routes', async () => {
    const { app } = harness();
    const response = await app.request('/tasks/123');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('FFBeacon test');
  });

  test('deep links issue the same session cookie as GET /', async () => {
    const { app } = harness();
    for (const path of ['/', '/index.html', '/tasks/123', '/settings/ffmpeg']) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('set-cookie') ?? '').toContain('ffbeacon_session=test-token');
      expect(response.headers.get('set-cookie') ?? '').toContain('HttpOnly');
      expect(response.headers.get('set-cookie') ?? '').toContain('SameSite=Strict');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });

  test('a direct /index.html request is an HTML response, not a raw asset', async () => {
    const { app } = harness();
    const response = await app.request('/index.html');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type') ?? '').toContain('text/html');
    expect(response.headers.get('set-cookie') ?? '').toContain('ffbeacon_session=test-token');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toContain('FFBeacon test');
  });

  test('every spelling that resolves to index.html is an HTML document', async () => {
    const { app } = harness();
    // The resolver decides by MIME type, so encoded, doubled-slash, trailing
    // slash and dot-segment spellings behave exactly like `/index.html`.
    const aliases = [
      '/index.html',
      '/index%2Ehtml',
      '/index%2ehtml',
      '/index.html/',
      '//index.html',
      '/assets/../index.html',
    ];
    for (const path of aliases) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type') ?? '').toContain('text/html');
      expect(response.headers.get('set-cookie') ?? '').toContain('ffbeacon_session=test-token');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toContain('FFBeacon test');
    }
  });

  test('an HTML file under assets/ is never sent as an immutable asset', async () => {
    const { app } = harness(undefined, {
      'assets/index.html': '<!doctype html><title>asset html</title>',
    });
    const response = await app.request('/assets/index.html');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie') ?? '').toContain('ffbeacon_session=test-token');
  });

  test('serves real assets and 404s missing assets', async () => {
    const { app } = harness();
    const asset = await app.request('/assets/app.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('console.log');
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    const missing = await app.request('/assets/missing.js');
    expect(missing.status).toBe(404);
  });

  test('unknown API routes return the error envelope', async () => {
    const { app } = harness();
    const response = await app.request('/api/nope', { headers: bearer });
    expect(response.status).toBe(404);
    expect((await envelope(response)).error?.code).toBe('not_found');
  });

  test('blocks path traversal outside the web root', async () => {
    const { app } = harness();
    const response = await app.request('/..%2f..%2fpackage.json');
    // Traversal either falls back to index.html or is rejected; it must not
    // return the repository package.json.
    const text = await response.text();
    expect(text).not.toContain('"workspaces"');
  });
});
