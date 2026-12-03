import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  API_INFO_PATH,
  APP_VERSION,
  genericEnvelopeSchema,
  type PublicInfoData,
  publicInfoSchema,
  type ServerFile,
} from '@ffbeacon/contract';
import open from 'open';
import { BUILD_COMMIT, currentBuild } from '../infra/build';
import { loadConfig } from '../infra/config';
import { AppError } from '../infra/errors';
import { detectFfmpeg } from '../infra/ffmpeg-path';
import { bindWithPortPolicy } from '../infra/listen';
import { clearIfStale, isProcessAlive, readLock, releaseLock, tryAcquireLock } from '../infra/lock';
import {
  type DataPaths,
  dataPaths,
  ensureDataDirs,
  resolveDataDir,
  resolveExecutableDir,
} from '../infra/paths';
import { readServerFile, serverUrl, writeServerFile } from '../infra/server-json';
import { isJsonOutput, logError, logInfo, writeJsonEnvelope } from '../stdio';
import { createApp, type ServerContext } from './app';
import { openDatabase, readMeta } from './db';
import { createTaskRunner, type TaskRunner } from './runner';
import { recoverInterruptedTasks } from './service/recovery';
import { cleanupTrialTemp } from './service/tmp';
import { createEventBus } from './sse';
import { webAssetsReady } from './static';

export interface ServeOptions {
  port?: number;
  open: boolean;
  portable: boolean;
  json: boolean;
}

/**
 * Boots the single local service:
 * data dir -> lock -> config -> ffmpeg -> SQLite -> Bun.serve -> server.json.
 * Returns on SIGINT/SIGTERM (or immediately when another live instance owns
 * the lock and merely needs its browser opened).
 */
export async function runServe(options: ServeOptions): Promise<number> {
  if (
    options.port !== undefined &&
    (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535)
  ) {
    throw new AppError(
      'parameter_invalid',
      'Port must be an integer between 0 and 65535.',
      'Use e.g. --port 7701, or omit --port.',
      { fields: [{ field: 'port', reason: 'out of range' }] },
    );
  }

  const jsonMode = isJsonOutput(options.json);
  const appModuleDir = join(import.meta.dir, '..', '..');
  const execDir = resolveExecutableDir(process.execPath, appModuleDir);
  const dataDir = resolveDataDir({
    portable: options.portable,
    platform: process.platform,
    env: process.env,
    home: homedir(),
    execDir,
  });
  const paths = dataPaths(dataDir);
  ensureDataDirs(paths);

  const bootId = crypto.randomUUID();
  const lockInfo = {
    pid: process.pid,
    boot_id: bootId,
    created_at: new Date().toISOString(),
  };

  if (tryAcquireLock(dataDir, lockInfo) === 'held') {
    const existing = await probeExisting(paths);
    if (existing) {
      const config = loadConfig(paths.configFile).config;
      await announceExisting(
        existing,
        options.open && config.server.open_browser && existing.info.web_assets,
        jsonMode,
      );
      return 0;
    }

    const lock = readLock(dataDir);
    if (lock && isProcessAlive(lock.pid) && lock.pid !== process.pid) {
      throw new AppError(
        'state_conflict',
        'The data directory is locked by a live process that does not match server.json.',
        'server.json is stale or belongs to a different instance: the lock owner is alive but did not answer /api/info with that boot_id and pid. Retry once; if it persists, stop the lock owner, or remove server.lock after confirming it is gone.',
        { pid: lock.pid, lock: paths.lockFile },
      );
    }

    if (!clearIfStale(dataDir)) {
      throw new AppError(
        'state_conflict',
        'The FFBeacon instance lock could not be taken over.',
        'Check permissions on the data directory or remove server.lock manually.',
        { lock: paths.lockFile },
      );
    }
    if (tryAcquireLock(dataDir, lockInfo) !== 'acquired') {
      throw new AppError(
        'state_conflict',
        'Another FFBeacon process started while taking over the lock.',
        'Retry the command.',
        { lock: paths.lockFile },
      );
    }
  }

  const configResult = loadConfig(paths.configFile);
  const config = configResult.config;
  const ffmpeg = detectFfmpeg(config.ffmpeg, execDir, { dataDir });
  const db = openDatabase(paths.dbFile);
  const events = createEventBus();
  let runner: TaskRunner | null = null;
  let stopped = false;

  const cleanup = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;
    const active = runner;
    runner = null;
    if (active) {
      try {
        await active.stop();
      } catch {
        // Everything is shutting down; a stuck kill must not block exit.
      }
    }
    events.close();
    try {
      db.close();
    } catch {
      // Closing twice during shutdown is harmless.
    }
    releaseLock(dataDir, bootId);
  };

  try {
    const meta = readMeta(db);
    const token = generateToken();
    const startedAt = Date.now();
    const webRoot = resolveWebRoot(import.meta.dir);
    const ctx: ServerContext = {
      version: APP_VERSION,
      commit: BUILD_COMMIT,
      bootId,
      startedAt,
      pid: process.pid,
      token,
      dataDir,
      configPath: paths.configFile,
      configWarnings: configResult.warnings,
      ffmpeg,
      db,
      webRoot,
      port: 0,
      events,
      execution: config.execution,
      documents: config.documents,
      outputDir: config.output.default_dir,
    };
    // A `running` row from a previous process is dead by definition; the temp
    // files it left behind are not trustworthy either (interface.md §4.3).
    await recoverInterruptedTasks(db, { events });
    cleanupTrialTemp(db, dataDir);
    const app = createApp(ctx);

    let boundServer: ReturnType<typeof Bun.serve> | undefined;
    const decision = bindWithPortPolicy({
      requestedPort: options.port ?? config.server.port,
      explicit: options.port !== undefined,
      bind: (port) => {
        const bound = Bun.serve({
          hostname: '127.0.0.1',
          port,
          fetch: app.fetch,
          // Bun closes a connection that stays idle for 10 s by default, which
          // kills `/api/events` before its 15 s ping; keep SSE open, but still
          // reap abandoned sockets eventually.
          idleTimeout: 120,
        });
        boundServer = bound;
        return { port: bound.port ?? port };
      },
    });
    ctx.port = decision.port;
    const server = boundServer;
    if (!server) {
      throw new Error('Bun.serve did not return a server');
    }

    writeServerFile(paths.serverFile, {
      schema: 1,
      port: decision.port,
      token,
      pid: process.pid,
      boot_id: bootId,
      started_at: new Date(startedAt).toISOString(),
      version: APP_VERSION,
      params_contract: meta.params_contract,
    });

    const url = serverUrl(decision.port);
    // Start the queue only after the socket is bound: a trial that fails
    // instantly still has a server that can publish its state.
    runner = createTaskRunner({
      db,
      dataDir,
      ffmpeg,
      execution: config.execution,
      events,
      build: currentBuild(bootId),
    });
    ctx.runner = runner;
    runner.start();
    if (!webAssetsReady(webRoot)) {
      logInfo(
        '[ffbeacon] no web assets in this build; API/CLI/SSE stay available and `/` serves a placeholder.',
      );
    }
    if (process.env.FFBEACON_DEBUG_EMBED === '1') {
      logEmbeddedFiles();
    }

    if (jsonMode) {
      writeJsonEnvelope({
        url,
        port: decision.port,
        pid: process.pid,
        boot_id: bootId,
        version: APP_VERSION,
        data_dir: dataDir,
        token_file: paths.serverFile,
        fell_back: decision.fellBack,
        already_running: false,
      });
    } else {
      logInfo(`FFBeacon ${APP_VERSION}`);
      logInfo(`URL:  ${url}`);
      logInfo(`Data: ${dataDir}`);
      logInfo(`Token: ${paths.serverFile} (Bearer, regenerated each start)`);
      if (decision.fellBack) {
        logInfo(
          `Port ${options.port ?? config.server.port} was busy; the OS assigned ${decision.port}.`,
        );
      }
      logInfo('Close this window to stop the service.');
    }

    if (options.open && config.server.open_browser && webAssetsReady(webRoot)) {
      void openBrowser(url);
    } else if (options.open && config.server.open_browser) {
      logInfo('[ffbeacon] skipping window: this build has no web UI to show.');
    }

    return await waitForShutdown(server, cleanup);
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function announceExisting(
  existing: ExistingInstance,
  shouldOpen: boolean,
  jsonMode: boolean,
): Promise<void> {
  const url = existing.info.server.url;
  if (jsonMode) {
    writeJsonEnvelope({
      url,
      port: existing.info.server.port,
      pid: existing.info.server.pid,
      boot_id: existing.info.server.boot_id,
      version: existing.info.version,
      already_running: true,
    });
  } else {
    logInfo(`FFBeacon is already running at ${url} (pid ${existing.info.server.pid}).`);
  }
  if (shouldOpen) {
    await openBrowser(url);
  }
}

interface ExistingInstance {
  info: PublicInfoData;
  serverFile: ServerFile;
}

/**
 * `/api/info` only counts as "the instance from server.json" when both its
 * boot_id and pid match the file exactly. Anything else is a stale file (or a
 * different process on the same port) and must not turn startup into a no-op.
 */
export function isSameInstance(serverFile: ServerFile, info: PublicInfoData): boolean {
  return info.server.boot_id === serverFile.boot_id && info.server.pid === serverFile.pid;
}

export type InfoFetcher = (url: string) => Promise<unknown>;

export async function probeExisting(
  paths: DataPaths,
  fetchInfo: InfoFetcher = fetchPublicInfo,
): Promise<ExistingInstance | null> {
  const serverFile = readServerFile(paths.serverFile);
  if (!serverFile) {
    return null;
  }
  try {
    const envelope = genericEnvelopeSchema.parse(
      await fetchInfo(`${serverUrl(serverFile.port)}${API_INFO_PATH}`),
    );
    if (!envelope.ok) {
      return null;
    }
    const info = publicInfoSchema.parse(envelope.data);
    return isSameInstance(serverFile, info) ? { info, serverFile } : null;
  } catch {
    return null;
  }
}

async function fetchPublicInfo(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
  return response.json();
}

function waitForShutdown(
  server: ReturnType<typeof Bun.serve>,
  cleanup: () => Promise<void>,
): Promise<number> {
  return new Promise<number>((resolve) => {
    let done = false;
    const shutdown = (reason: string) => {
      if (done) {
        return;
      }
      done = true;
      logInfo(`[ffbeacon] ${reason}; stopping.`);
      try {
        server.stop(true);
      } catch {
        // Already stopped.
      }
      // `stop` kills the ffmpeg tree, so shutdown waits for it before exit.
      void cleanup().finally(() => resolve(0));
    };
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('exit', () => {
      void cleanup();
    });
  });
}

function resolveWebRoot(moduleDir: string): string {
  const candidates = [join(moduleDir, 'embed'), join(moduleDir, '..', '..', 'embed')];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  return candidates[0];
}

function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64url');
}

function logEmbeddedFiles(): void {
  const files = (Bun as unknown as { embeddedFiles?: Array<{ name: string }> }).embeddedFiles;
  const names = (files ?? []).map((file) => file.name);
  logInfo(`[ffbeacon] embedded files (${names.length}): ${names.join(', ')}`);
}

async function openBrowser(url: string): Promise<void> {
  const forced = (process.env.FFBEACON_OPEN ?? '').trim().toLowerCase();
  if (forced !== 'browser' && process.platform === 'win32' && openAppWindow(url)) {
    return;
  }
  try {
    await open(url);
  } catch (error) {
    logError(
      `[ffbeacon] could not open the default browser: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Desktop form without a shell (docs/design.md §6): a Chromium app-mode window
 * has no tabs or address bar but keeps the normal browser engine. Returns
 * false when no Chromium-family browser is installed, so the caller falls back
 * to the default browser. `FFBEACON_OPEN=browser` skips this path entirely.
 */
function openAppWindow(url: string): boolean {
  const roots = [
    process.env['PROGRAMFILES(X86)'],
    process.env.PROGRAMFILES,
    process.env.LOCALAPPDATA,
  ].filter((root): root is string => typeof root === 'string' && root !== '');
  const candidates: string[] = [];
  for (const root of roots) {
    candidates.push(join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    candidates.push(join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }
    try {
      const child = Bun.spawn({
        cmd: [
          candidate,
          `--app=${url}`,
          '--window-size=1280,860',
          '--no-first-run',
          '--no-default-browser-check',
        ],
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      child.unref();
      return true;
    } catch {
      // Try the next browser; the default browser remains the fallback.
    }
  }
  return false;
}
