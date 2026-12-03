import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ENVELOPE_SCHEMA_VERSION, PARAMS_CONTRACT } from '../packages/contract/src/constants';

/**
 * Packaging smoke: start a server in an isolated data directory and assert the
 * contract, the UI shell and the guide are all reachable. Runs against the
 * compiled exe by default; `--dev` uses the source entry instead. With
 * `--sample <file>` it also runs probe → trial(copy) → verify.
 *
 *   bun run smoke                       # dist exe
 *   bun run smoke --dev                 # apps/core/src/main.ts (needs build:web)
 *   bun run smoke --no-ffmpeg           # missing-ffmpeg path
 *   bun run smoke --sample D:\clip.mp4  # end-to-end probe/trial/verify
 */

const dev = process.argv.includes('--dev');
const noFfmpeg = process.argv.includes('--no-ffmpeg');
const sampleFlag = process.argv.indexOf('--sample');
const sample = sampleFlag >= 0 ? process.argv[sampleFlag + 1] : undefined;
const root = resolve(import.meta.dir, '..');
const exe = join(root, 'apps', 'core', 'dist', 'ffbeacon.exe');
const dataDir = mkdtempSync(join(tmpdir(), 'ffbeacon-smoke-'));
const port = 7704;

const command = dev ? ['bun', 'run', join(root, 'apps', 'core', 'src', 'main.ts')] : [exe];

const child = Bun.spawn({
  cmd: [...command, 'serve', '--no-open', '--port', String(port)],
  cwd: root,
  env: {
    ...process.env,
    LOCALAPPDATA: dataDir,
    // `--no-ffmpeg` proves the missing-ffmpeg path still starts and serves.
    ...(noFfmpeg ? { PATH: 'C:\\Windows\\System32' } : {}),
  },
  stdout: 'ignore',
  stderr: 'pipe',
});

let failed = false;
const fail = (message: string): void => {
  failed = true;
  console.error(`FAIL ${message}`);
};

async function waitForInfo(url: string): Promise<Record<string, unknown> | null> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return (await response.json()) as Record<string, unknown>;
      }
    } catch {
      // Not listening yet.
    }
    await Bun.sleep(250);
  }
  return null;
}

try {
  const base = `http://127.0.0.1:${port}`;
  const envelope = await waitForInfo(`${base}/api/info`);
  if (envelope === null) {
    fail('server did not answer /api/info within 10s');
  } else {
    const data = envelope.data as Record<string, unknown> | undefined;
    if (envelope.ok !== true || data === undefined) {
      fail(`/api/info envelope: ${JSON.stringify(envelope).slice(0, 200)}`);
    } else {
      if (data.schema !== ENVELOPE_SCHEMA_VERSION) {
        fail(`schema ${String(data.schema)} != ${ENVELOPE_SCHEMA_VERSION}`);
      }
      if (data.params_contract !== PARAMS_CONTRACT) {
        fail(`params_contract ${String(data.params_contract)} != ${PARAMS_CONTRACT}`);
      }
      if (data.web_assets !== true) {
        fail('web_assets is false: this build did not embed the UI');
      }
      if (noFfmpeg && (data.ffmpeg as { present?: boolean } | undefined)?.present !== false) {
        fail('ffmpeg is still detected although --no-ffmpeg was requested');
      }
    }

    const index = await fetch(`${base}/`);
    const indexHtml = await index.text();
    if (index.status !== 200 || !indexHtml.includes('FFBeacon')) {
      fail(`/ -> ${index.status}`);
    }
    const guide = await fetch(`${base}/guide/index.json`);
    if (guide.status !== 200) {
      fail(`/guide/index.json -> ${guide.status}`);
    }

    if (sample !== undefined) {
      const token = readToken(dataDir);
      if (token === null) {
        fail('server.json was not written; cannot run --sample');
      } else {
        await runSample(base, token, sample);
      }
    }
  }
} finally {
  child.kill();
  await child.exited.catch(() => undefined);
  rmSync(dataDir, { recursive: true, force: true });
}

if (failed) {
  process.exitCode = 1;
} else {
  console.log(`ok: FFBeacon ${dev ? 'source' : 'exe'} smoke passed (port ${port})`);
}

function readToken(dataDir: string): string | null {
  for (const candidate of [
    join(dataDir, 'FFBeacon', 'server.json'),
    join(dataDir, 'ffbeacon', 'server.json'),
  ]) {
    if (existsSync(candidate)) {
      try {
        return (JSON.parse(readFileSync(candidate, 'utf8')) as { token?: string }).token ?? null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** probe → trial(copy) → wait → verify; render stops at the draft gate. */
async function runSample(base: string, token: string, file: string): Promise<void> {
  const headers = { Authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const call = async (path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return (await response.json()) as {
      ok?: boolean;
      data?: Record<string, unknown>;
      error?: { code?: string };
    };
  };

  const probe = await call('/api/probe', { path: file });
  const mediaId = probe.data?.media_id;
  if (probe.ok !== true || typeof mediaId !== 'string') {
    fail(`probe failed: ${probe.error?.code ?? 'unknown'}`);
    return;
  }

  const trial = await call('/api/trial', {
    media_id: mediaId,
    params: { video: { mode: 'copy' } },
    dedupe: false,
    created_by: 'cli',
  });
  const tasks = (trial.data?.tasks ?? []) as Array<{ id?: string }>;
  const taskId = tasks[0]?.id;
  if (trial.ok !== true || typeof taskId !== 'string') {
    fail(`trial failed: ${trial.error?.code ?? 'unknown'}`);
    return;
  }

  let status = '';
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const show = await call(`/api/tasks/${taskId}`);
    status = String((show.data?.summary as { status?: string } | undefined)?.status ?? '');
    if (['done', 'failed', 'canceled', 'rejected'].includes(status)) {
      break;
    }
    await Bun.sleep(250);
  }
  if (status !== 'done') {
    fail(`trial ${taskId} settled as ${status || 'timeout'}`);
    return;
  }

  const verify = await call(`/api/tasks/${taskId}/verify`);
  const passed = (verify.data as { passed?: boolean } | undefined)?.passed;
  if (verify.ok !== true || passed !== true) {
    fail(`verify did not pass: ${JSON.stringify(verify).slice(0, 200)}`);
    return;
  }

  const draft = await call('/api/render', {
    from_trial: taskId,
    output: join(dataDir, 'smoke-out.mp4'),
    overwrite: true,
    created_by: 'cli',
  });
  if (draft.ok !== true) {
    fail(`render draft failed: ${draft.error?.code ?? 'unknown'}`);
    return;
  }
  console.log(`sample: probe/trial/verify ok, render draft ${String(draft.data?.id ?? '')}`);
}
