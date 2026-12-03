import type { Database } from 'bun:sqlite';
import {
  API_EVENTS_PATH,
  API_FFMPEG_INSTALL_PATH,
  API_FS_PATH,
  API_INFO_PATH,
  API_MCP_PATH,
  API_MEDIA_FILE_PATH,
  API_MEDIA_THUMBNAIL_PATH,
  API_TASK_CONFIRM_PATH,
  API_TASK_FILE_PATH,
  API_TASK_PIN_PATH,
  API_TASK_REJECT_PATH,
  API_TASK_THUMBNAIL_PATH,
  API_TMP_CLEANUP_PATH,
  API_TMP_PATH,
  API_TRIAL_PREVIEW_PATH,
  COMMAND_SPECS,
  type Config,
  ENVELOPE_SCHEMA_VERSION,
  errorEnvelope,
  type FfmpegInfo,
  type InfoData,
  infoDataSchema,
  makeError,
  okEnvelope,
  PARAMS_CONTRACT,
  type PublicInfoData,
  publicInfoSchema,
  type Warning,
} from '@ffbeacon/contract';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { AppError } from '../infra/errors';
import { handleMcpRequest } from '../mcp/server';
import {
  hasValidSession,
  hasValidToken,
  isAllowedHost,
  isAllowedOrigin,
  isAuthorized,
  sessionCookieHeader,
} from './auth';
import { readCounts, readMeta } from './db';
import { json } from './reply';
import { cancelRoute } from './routes/cancel';
import { doctorRoute } from './routes/doctor';
import { eventsRoute } from './routes/events';
import { ffmpegInstallStartRoute, ffmpegInstallStateRoute } from './routes/ffmpeg-install';
import { fsRoute } from './routes/fs';
import { inspectRoute } from './routes/inspect';
import { taskLogRoute } from './routes/log';
import { mediaFileRoute, mediaThumbnailRoute } from './routes/media';
import { taskPinRoute } from './routes/pin';
import { presetsRoute } from './routes/presets';
import { probeRoute } from './routes/probe';
import { rawRoute } from './routes/raw';
import { renderRoute } from './routes/render';
import { confirmRoute, rejectRoute } from './routes/review';
import { settingsRoute } from './routes/settings';
import { suggestRoute } from './routes/suggest';
import { taskDetailRoute, taskFileRoute, taskListRoute, taskThumbnailRoute } from './routes/tasks';
import { tmpCleanupRoute, tmpUsageRoute } from './routes/tmp';
import { trialPreviewRoute, trialRoute } from './routes/trial';
import { verifyRoute } from './routes/verify';
import type { TaskRunner } from './runner';
import type { DoctorIo } from './service/doctor';
import type { InstallIo } from './service/ffmpeg-install';
import type { FsIo } from './service/fs';
import type { InspectIo } from './service/inspect';
import type { ProbeIo } from './service/probe';
import type { RawIo } from './service/raw';
import type { ThumbnailRunner } from './service/thumbnail';
import type { VerifyIo } from './service/verify';
import { createEventBus, type EventBus } from './sse';
import { looksLikeAsset, readWebAsset, webAssetsReady } from './static';

export interface ServerDeps {
  probeIo?: ProbeIo;
  fsIo?: FsIo;
  thumbnailRun?: ThumbnailRunner;
  doctorIo?: DoctorIo;
  inspectIo?: InspectIo;
  rawIo?: RawIo;
  installIo?: Partial<InstallIo>;
  verifyIo?: VerifyIo;
}

export interface ServerContext {
  version: string;
  /** Git commit of this build, or null when the build carries none. */
  commit: string | null;
  bootId: string;
  startedAt: number;
  pid: number;
  token: string;
  dataDir: string;
  configPath: string;
  configWarnings: Warning[];
  ffmpeg: FfmpegInfo;
  db: Database;
  webRoot: string;
  /** Assigned once Bun.serve reports the real port; 0 before that. */
  port: number;
  /** Overrides the `GET /api/fs` starting directory (defaults to the user home). */
  homeDir?: string;
  /** Test seam: replace process/file IO without touching the routes. */
  deps?: ServerDeps;
  /** In-process fan-out for `/api/events`; created per app when omitted. */
  events?: EventBus;
  execution: Config['execution'];
  documents: Config['documents'];
  /** `output.default_dir`; live value updated by `PATCH /api/settings`. */
  outputDir?: string | null;
  /** Started by `serve`; tests that only exercise REST may omit it. */
  runner?: TaskRunner;
}

type RouteHandler = (c: Context) => Response | Promise<Response>;

export function createApp(ctx: ServerContext): Hono {
  const app = new Hono();
  const events = ctx.events ?? createEventBus();

  app.use('*', async (c, next) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !isAllowedOrigin(origin, ctx.port)) {
      return json(
        errorEnvelope(
          makeError(
            'unauthorized',
            'The request origin is not allowed.',
            'Open the UI from the local FFBeacon URL reported by `ffbeacon info`.',
          ),
        ),
        403,
      );
    }
    if (!isAllowedHost(c.req.header('host'))) {
      return json(
        errorEnvelope(
          makeError(
            'unauthorized',
            'The request host is not a loopback address.',
            'Use http://127.0.0.1:<port>.',
          ),
        ),
        403,
      );
    }
    await next();
    if (!c.res.headers.has('X-Content-Type-Options')) {
      c.res.headers.set('X-Content-Type-Options', 'nosniff');
    }
  });

  // Auth is part of each registered route, not an `/api/*` blanket: a path
  // that matches no route (`/api`, `/api/info/`, `/api/schema`) is a plain 404
  // envelope instead of a 401 caused by a trailing slash or a path that no
  // handler could ever read.
  const handlers: Record<string, RouteHandler> = {
    info: (c) => infoHandler(c, ctx),
    probe: (c) => probeRoute(c, ctx),
    status: (c) => taskListRoute(c, ctx),
    show: (c) => taskDetailRoute(c, ctx),
    config: (c) => settingsRoute(c, ctx),
    doctor: (c) => doctorRoute(c, ctx),
    presets: (c) => presetsRoute(c, ctx),
    suggest: (c) => suggestRoute(c, ctx),
    inspect: (c) => inspectRoute(c, ctx),
    trial: (c) => trialRoute(c, ctx),
    render: (c) => renderRoute(c, ctx),
    cancel: (c) => cancelRoute(c, ctx),
    log: (c) => taskLogRoute(c, ctx),
    raw: (c) => rawRoute(c, ctx),
    verify: (c) => verifyRoute(c, ctx),
  };

  const requireAuth: MiddlewareHandler = async (c, next) => {
    if (isAuthorized(c, ctx.token)) {
      await next();
      return;
    }
    return json(
      errorEnvelope(
        makeError(
          'unauthorized',
          'Authentication is required.',
          'Send `Authorization: Bearer <token>` from server.json, or open the UI to get a session cookie.',
        ),
      ),
      401,
    );
  };

  // `raw` executes arbitrary tool arguments, so only the Bearer token may call
  // it; the browser session is deliberately not accepted (interface.md §5.3).
  const requireBearerOnly: MiddlewareHandler = async (c, next) => {
    if (hasValidToken(c, ctx.token)) {
      await next();
      return;
    }
    return json(
      errorEnvelope(
        makeError(
          'unauthorized',
          'This endpoint is reserved for the server Bearer token.',
          'Use the CLI; the browser UI cannot execute raw tool commands.',
        ),
      ),
      401,
    );
  };

  // Review is a human decision: only the UI session cookie may confirm or
  // reject (interface.md §5.4). A Bearer caller gets `human_only`, not 401.
  const requireHumanSession: MiddlewareHandler = async (c, next) => {
    if (hasValidSession(c, ctx.token)) {
      await next();
      return;
    }
    if (hasValidToken(c, ctx.token)) {
      return json(
        errorEnvelope(
          makeError(
            'human_only',
            'This action is reserved for a human in the FFBeacon UI.',
            'Open the FFBeacon UI; agents can read but not write human-only resources (review, settings, presets).',
          ),
        ),
        403,
      );
    }
    return json(
      errorEnvelope(
        makeError(
          'unauthorized',
          'Authentication is required.',
          'Open the FFBeacon UI to get a session cookie.',
        ),
      ),
      401,
    );
  };

  // REST surface is derived from the same CommandSpec registry as the CLI.
  for (const spec of COMMAND_SPECS) {
    const handler = handlers[spec.name];
    if (!handler) {
      continue;
    }
    for (const route of spec.rest) {
      app.use(route.path, async (c, next) => {
        // `/api/info` is public in its minimal shape; `?full=1` is not.
        if (route.path === API_INFO_PATH && c.req.query('full') !== '1') {
          await next();
          return;
        }
        return requireAuth(c, next);
      });
      if (route.human_only) {
        app.use(route.path, (c, next) => requireHumanSession(c, next));
      }
      if (route.token_only) {
        app.use(route.path, (c, next) => requireBearerOnly(c, next));
      }
      if (route.method === 'GET') {
        app.get(route.path, handler);
      } else if (route.method === 'POST') {
        app.post(route.path, handler);
      } else if (route.method === 'PATCH') {
        app.patch(route.path, handler);
      } else {
        app.delete(route.path, handler);
      }
    }
  }

  // `/api/events` is the one route the UI opens without a Bearer token: it
  // accepts only the session cookie issued by `GET /` (interface.md §4.3).
  app.use(API_EVENTS_PATH, async (c, next) => {
    if (!hasValidSession(c, ctx.token)) {
      return json(
        errorEnvelope(
          makeError(
            'unauthorized',
            'The event stream requires the UI session cookie.',
            'Open the FFBeacon UI from the local URL, then reconnect the stream.',
          ),
        ),
        401,
      );
    }
    await next();
  });
  app.get(API_EVENTS_PATH, (c) => eventsRoute(c, ctx, events));

  // File picker and preview live outside the command registry (they have no CLI
  // command) but share the same auth policy.
  app.use(API_FS_PATH, requireAuth);
  app.get(API_FS_PATH, (c) => fsRoute(c, ctx));

  // Compile-only preview for the confirmation sheet: same body as `/api/trial`,
  // same auth, no task row.
  app.use(API_TRIAL_PREVIEW_PATH, requireAuth);
  app.post(API_TRIAL_PREVIEW_PATH, (c) => trialPreviewRoute(c, ctx));

  // Retention sweep on demand: the UI queue exposes it as one action.
  // One-click ffmpeg fetch is a human action from the settings card.
  app.use(API_FFMPEG_INSTALL_PATH, requireAuth);
  app.get(API_FFMPEG_INSTALL_PATH, (c) => ffmpegInstallStateRoute(c, ctx));
  app.post(API_FFMPEG_INSTALL_PATH, requireHumanSession, (c) => ffmpegInstallStartRoute(c, ctx));

  // MCP clients authenticate with the same Bearer token as the CLI.
  app.all(API_MCP_PATH, requireBearerOnly, (c) => handleMcpRequest(c.req.raw, ctx));

  app.use(API_TMP_CLEANUP_PATH, requireAuth);
  app.post(API_TMP_CLEANUP_PATH, (c) => tmpCleanupRoute(c, ctx));
  app.use(API_TMP_PATH, requireAuth);
  app.get(API_TMP_PATH, (c) => tmpUsageRoute(c, ctx));

  // Review is a human decision: only the UI session cookie may confirm or
  // reject (interface.md §5.4). A Bearer caller gets `human_only`, not 401.
  app.use(API_TASK_CONFIRM_PATH, requireHumanSession);
  app.post(API_TASK_CONFIRM_PATH, (c) => confirmRoute(c, ctx));
  app.use(API_TASK_REJECT_PATH, requireHumanSession);
  app.post(API_TASK_REJECT_PATH, (c) => rejectRoute(c, ctx));

  // Pinning is a UI decision too (docs/spec.md §6.5): it protects artifacts
  // from the retention sweep and lives outside the agent-facing registry.
  app.use(API_TASK_PIN_PATH, requireHumanSession);
  app.post(API_TASK_PIN_PATH, (c) => taskPinRoute(c, ctx));

  // Settings, presets, and review are human-only where the registry says so;
  // the auth middleware above already ran. Settings are readable with either
  // credential but only a browser session may change them (interface.md §7/§8).
  app.use(API_MEDIA_FILE_PATH, requireAuth);
  app.on(['GET', 'HEAD'], API_MEDIA_FILE_PATH, (c) => mediaFileRoute(c, ctx));

  app.use(API_MEDIA_THUMBNAIL_PATH, requireAuth);
  app.get(API_MEDIA_THUMBNAIL_PATH, (c) => mediaThumbnailRoute(c, ctx));

  // Task artifacts (interface.md §5.5/§8) serve only that row's `output_path`
  // and take the same credential as `/api/fs` and the media file endpoints.
  app.use(API_TASK_FILE_PATH, requireAuth);
  app.on(['GET', 'HEAD'], API_TASK_FILE_PATH, (c) => taskFileRoute(c, ctx));
  app.use(API_TASK_THUMBNAIL_PATH, requireAuth);
  app.get(API_TASK_THUMBNAIL_PATH, (c) => taskThumbnailRoute(c, ctx));

  // `/api` and `/api/...` are API space even when no route matches them: both
  // answer the JSON envelope and never fall back to the SPA shell.
  const apiNotFound: RouteHandler = (_c) =>
    json(
      errorEnvelope(
        makeError('not_found', 'No API route matches this request.', 'Check the `schema` command.'),
      ),
      404,
    );
  app.all('/api', apiNotFound);
  app.all('/api/*', apiNotFound);

  // Every HTML response goes through `htmlDocument`, so `/`, the shell itself
  // and any SPA deep link carry the session cookie and `no-store`. The
  // requested spelling does not matter: the resolver decides by MIME type, so
  // `/index%2Ehtml`, `/index.html/`, `//index.html` or `/assets/../index.html`
  // cannot slip through as a cacheable raw file.
  app.get('*', async (c) => {
    const pathname = new URL(c.req.url).pathname;
    const asset = await readWebAsset(ctx.webRoot, pathname);
    if (asset) {
      return asset.html ? htmlDocument(asset.response, ctx.token) : asset.response;
    }
    if (looksLikeAsset(pathname)) {
      return c.text('Not found', 404);
    }
    return indexDocument(ctx);
  });

  app.onError((error, _c) => {
    if (error instanceof AppError) {
      return json(errorEnvelope(error.toErrorInfo()), error.status);
    }
    console.error('[ffbeacon] unhandled request error:', error);
    return json(
      errorEnvelope(
        makeError(
          'unknown',
          'The server hit an unexpected error.',
          'Check the server console, then retry.',
        ),
      ),
      500,
    );
  });

  app.notFound((c) => {
    if (new URL(c.req.url).pathname.startsWith('/api/')) {
      return json(
        errorEnvelope(
          makeError(
            'not_found',
            'No API route matches this request.',
            'Check the `schema` command.',
          ),
        ),
        404,
      );
    }
    return c.text('Not found', 404);
  });

  return app;
}

/**
 * `/api/info` without `full=1`: minimal identity + counts, no local paths.
 * With `full=1` the auth middleware has already required a Bearer token or
 * the UI session cookie; the CLI `info` command is the main caller.
 */
function infoHandler(c: Context, ctx: ServerContext): Response {
  const meta = readMeta(ctx.db);
  const server = {
    url: `http://127.0.0.1:${ctx.port}`,
    port: ctx.port,
    pid: ctx.pid,
    boot_id: ctx.bootId,
    uptime: uptimeSeconds(ctx),
  };

  if (c.req.query('full') === '1') {
    const data: InfoData = infoDataSchema.parse({
      version: ctx.version,
      commit: ctx.commit,
      schema: ENVELOPE_SCHEMA_VERSION,
      params_contract: meta.params_contract,
      seq: meta.seq,
      web_assets: webAssetsReady(ctx.webRoot),
      server,
      ffmpeg: ctx.ffmpeg,
      counts: readCounts(ctx.db),
      config: {
        path: ctx.configPath,
        warnings: ctx.configWarnings,
        documents: ctx.documents,
      },
      data_dir: ctx.dataDir,
    });
    return json(okEnvelope(data, ffmpegWarnings(ctx.ffmpeg)));
  }

  const data: PublicInfoData = publicInfoSchema.parse({
    version: ctx.version,
    commit: ctx.commit,
    schema: ENVELOPE_SCHEMA_VERSION,
    params_contract: meta.params_contract,
    web_assets: webAssetsReady(ctx.webRoot),
    server,
    counts: readCounts(ctx.db),
    ffmpeg: {
      present: ctx.ffmpeg.path !== null,
      version: ctx.ffmpeg.version,
    },
    config: { warnings: ctx.configWarnings, documents: ctx.documents },
  });
  return json(okEnvelope(data, ffmpegWarnings(ctx.ffmpeg)));
}

function uptimeSeconds(ctx: ServerContext): number {
  return Number(((Date.now() - ctx.startedAt) / 1000).toFixed(1));
}

/** Reads the SPA shell and hands out the UI session cookie with `no-store`. */
async function indexDocument(ctx: ServerContext): Promise<Response> {
  const index = await readWebAsset(ctx.webRoot, '/index.html');
  if (!index) {
    // Core is usable without a UI: serve a readable placeholder, never a 503.
    return placeholderDocument(ctx);
  }
  return htmlDocument(index.response, ctx.token);
}

function placeholderDocument(ctx: ServerContext): Response {
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FFBeacon 已启动</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
         font: 15px/1.6 system-ui, "Segoe UI", "Microsoft YaHei", sans-serif;
         background: #f7f5f2; color: #2b2926; }
  main { width: min(560px, calc(100% - 32px)); padding: 28px 30px; border-radius: 14px;
         border: 1px solid #e3ded7; background: #fffdfa; }
  h1 { margin: 0 0 6px; font-size: 20px; }
  p { margin: 10px 0; color: #6b665e; }
  code { font-family: ui-monospace, Consolas, monospace; background: #f1ede7;
         border: 1px solid #e3ded7; border-radius: 6px; padding: 1px 6px; }
  @media (prefers-color-scheme: dark) {
    body { background: #1c1b19; color: #ece8e2; }
    main { background: #242320; border-color: #3a3733; }
    p { color: #b2aba1; }
    code { background: #2c2a26; border-color: #3a3733; }
  }
</style>
</head>
<body>
<main>
  <h1>FFBeacon 服务已启动</h1>
  <p>这个运行形态没有携带网页界面（<code>web_assets: false</code>）。API、CLI 与实时事件照常可用。</p>
  <p>源码运行：先执行 <code>bun run build:web</code>，再重启服务。发布版 exe 应自带界面；若仍看到此页，请重新下载完整包。</p>
  <p style="font-size:13px">版本 ${ctx.version} · 参数契约 v${PARAMS_CONTRACT} · 状态接口 <code>/api/info</code></p>
</main>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** Every HTML response hands out the UI session cookie, deep links included. */
function htmlDocument(index: Response, token: string): Response {
  index.headers.set('Cache-Control', 'no-store');
  index.headers.append('Set-Cookie', sessionCookieHeader(token));
  return index;
}

function ffmpegWarnings(ffmpeg: FfmpegInfo): Warning[] {
  const warnings: Warning[] = [];
  if (!ffmpeg.path) {
    warnings.push({
      code: 'ffmpeg_missing',
      message:
        'ffmpeg was not found (config, ./bin next to the executable, or PATH); encoding is unavailable.',
    });
  } else if (!ffmpeg.ffprobe) {
    warnings.push({
      code: 'ffmpeg_missing',
      message: 'ffprobe was not found next to ffmpeg or on PATH; probing is unavailable.',
    });
  }
  return warnings;
}
