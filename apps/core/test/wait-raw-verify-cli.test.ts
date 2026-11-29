import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_CONFIG,
  ENVELOPE_SCHEMA_VERSION,
  genericEnvelopeSchema,
  okEnvelope,
  PARAMS_CONTRACT,
  type TaskSummary,
  waitDataSchema,
} from '@ffbeacon/contract';
import { waitForTasks } from '../src/cli/wait';

const appRoot = join(import.meta.dir, '..');
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function summary(id: string, status: TaskSummary['status']): TaskSummary {
  const terminal = ['done', 'failed', 'canceled', 'rejected'].includes(status);
  return {
    id,
    seq: 1,
    kind: 'trial',
    status,
    terminal,
    next_action: status === 'draft' ? 'confirm' : terminal ? null : 'wait',
    group_id: 'g_1',
    source_name: 'a.mp4',
    output_name: 'a.ffbeacon.mp4',
    params_label: 'H.264 · CRF 23',
    progress: null,
    phase: null,
    speed: null,
    eta_seconds: null,
    output_bytes: null,
    ssim: null,
    error_code: null,
    created_by: 'cli',
    created_at: '2026-11-19T00:00:00.000Z',
    finished_at: null,
    pinned: false,
  };
}

describe('waitForTasks', () => {
  test('returns immediately when every task is terminal', async () => {
    let calls = 0;
    const data = await waitForTasks(
      ['t_1', 't_2'],
      { timeoutMs: 10_000, intervalMs: 50 },
      {
        fetchTask: async (id) => {
          calls += 1;
          return summary(id, 'done');
        },
      },
    );
    expect(calls).toBe(2);
    expect(data).toMatchObject({ pending_review: false, timed_out: false });
    expect(waitDataSchema.parse(data).tasks.map((task) => task.id)).toEqual(['t_1', 't_2']);
  });

  test('a draft stops the wait as pending review, never as a timeout', async () => {
    const data = await waitForTasks(
      ['t_1', 't_2'],
      { timeoutMs: 0, intervalMs: 50 },
      {
        fetchTask: async (id) => summary(id, id === 't_1' ? 'draft' : 'queued'),
      },
    );
    expect(data).toMatchObject({ pending_review: true, timed_out: false });
  });

  test('polls until the queue drains and reports the elapsed time', async () => {
    let clock = 0;
    const statuses: TaskSummary['status'][] = ['queued', 'running', 'done'];
    let index = 0;
    const data = await waitForTasks(
      ['t_1'],
      { timeoutMs: 10_000, intervalMs: 100 },
      {
        fetchTask: async () => summary('t_1', statuses[index] as TaskSummary['status']),
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
          index += 1;
        },
      },
    );
    expect(data).toMatchObject({ pending_review: false, timed_out: false, waited_ms: 200 });
    expect(clock).toBe(200);
  });

  test('reports a timeout with the last snapshot instead of throwing', async () => {
    let clock = 0;
    const data = await waitForTasks(
      ['t_1'],
      { timeoutMs: 250, intervalMs: 100 },
      {
        fetchTask: async () => summary('t_1', 'running'),
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      },
    );
    expect(data).toMatchObject({ pending_review: false, timed_out: true });
    expect(data.waited_ms).toBeGreaterThanOrEqual(250);
    expect(data.tasks[0]?.status).toBe('running');
  });
});

function detail(summaryValue: TaskSummary): unknown {
  return {
    summary: summaryValue,
    media: null,
    output_media: null,
    params: null,
    params_hash: null,
    params_contract: null,
    derived_params_hash: null,
    build: { created: null, runner: null },
    compiled: null,
    argv: [],
    metrics: null,
    warnings: [],
    error: null,
    review: { note: null, reviewed_at: null, confirmed_at: null },
    log_tail: [],
    log_path: null,
    source_path: null,
    output_path: null,
    overwrite: false,
    derived_from_task_id: null,
  };
}

interface StubState {
  status: TaskSummary['status'];
  passed: boolean;
  rawBody: unknown;
}

function stubServer(state: StubState) {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname === '/api/info') {
        const port = Number(url.port);
        return Response.json(
          okEnvelope({
            version: '0.2.0',
            schema: ENVELOPE_SCHEMA_VERSION,
            params_contract: PARAMS_CONTRACT,
            web_assets: true,
            server: {
              url: `http://127.0.0.1:${port}`,
              port,
              pid: 4242,
              boot_id: 'stub-boot',
              uptime: 1,
            },
            counts: { drafts: 0, queued: 0, running: 0 },
            ffmpeg: { present: true, version: '9.0' },
            config: { warnings: [], documents: DEFAULT_CONFIG.documents },
          }),
        );
      }
      if (request.headers.get('authorization') !== 'Bearer stub-token') {
        return Response.json(
          {
            schema: 1,
            ok: false,
            data: null,
            warnings: [],
            error: {
              code: 'unauthorized',
              message: 'Authentication is required.',
              hint: 'Send a Bearer token.',
              details: {},
            },
          },
          { status: 401 },
        );
      }
      const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(url.pathname);
      if (taskMatch) {
        const id = decodeURIComponent(taskMatch[1] as string);
        return Response.json(okEnvelope(detail(summary(id, state.status))));
      }
      const verifyMatch = /^\/api\/tasks\/([^/]+)\/verify$/.exec(url.pathname);
      if (verifyMatch) {
        const id = decodeURIComponent(verifyMatch[1] as string);
        return Response.json(
          okEnvelope({
            task_id: id,
            output_path: 'C:/v/out.mp4',
            file_bytes: 100,
            source_bytes: 200,
            size_ratio: 0.5,
            passed: state.passed,
            checks: [
              {
                name: 'encoder',
                severity: state.passed ? 'pass' : 'fail',
                expected: 'h264',
                actual: state.passed ? 'h264' : 'hevc',
              },
            ],
          }),
        );
      }
      if (url.pathname === '/api/raw' && request.method === 'POST') {
        state.rawBody = await request.json();
        return Response.json(
          okEnvelope({
            raw_id: 'raw_stub',
            tool: 'ffmpeg',
            argv: ['-i', 'a.mp4'],
            dry_run: false,
            exit_code: 1,
            duration_ms: 12,
            timed_out: false,
            log_path: 'C:/data/logs/raw/raw_stub.log',
            from_task: null,
            stderr_tail: 'Unknown encoder',
          }),
        );
      }
      return new Response('not found', { status: 404 });
    },
  });
  cleanups.push(() => server.stop(true));
  return server;
}

function envFor(port: number): Record<string, string> {
  const lad = tempDir('ffbeacon-lad-');
  const dataDir = join(lad, 'FFBeacon');
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(
    join(dataDir, 'server.json'),
    JSON.stringify({
      schema: 1,
      port,
      token: 'stub-token',
      pid: 4242,
      boot_id: 'stub-boot',
      started_at: '2026-11-19T00:00:00.000Z',
      version: '0.2.0',
      params_contract: 1,
    }),
  );
  return { LOCALAPPDATA: lad, FFBEACON_SERVER: `127.0.0.1:${port}` };
}

async function runCliAsync(args: string[], env: Record<string, string>) {
  const proc = Bun.spawn({
    cmd: [process.execPath, 'run', 'src/main.ts', ...args],
    cwd: appRoot,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1', ...env },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

describe('wait / verify / raw CLI', () => {
  test('wait exits 0 with pending_review when a draft appears', async () => {
    const server = stubServer({ status: 'draft', passed: true, rawBody: null });
    const result = await runCliAsync(['wait', 't_1', '--json'], envFor(server.port ?? 0));
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    const data = waitDataSchema.parse(genericEnvelopeSchema.parse(JSON.parse(result.stdout)).data);
    expect(data.pending_review).toBe(true);
    expect(data.timed_out).toBe(false);
  });

  test('wait exits 4 when the deadline passes before the task finishes', async () => {
    const server = stubServer({ status: 'running', passed: true, rawBody: null });
    const result = await runCliAsync(
      ['wait', 't_1', '--timeout', '0', '--interval', '1', '--json'],
      envFor(server.port ?? 0),
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(4);
    const data = waitDataSchema.parse(genericEnvelopeSchema.parse(JSON.parse(result.stdout)).data);
    expect(data.timed_out).toBe(true);
  });

  test('verify exits 1 when a check fails, 0 when every check passes', async () => {
    const failing = stubServer({ status: 'done', passed: false, rawBody: null });
    const bad = await runCliAsync(['verify', 't_1', '--json'], envFor(failing.port ?? 0));
    expect(bad.exitCode, bad.stdout + bad.stderr).toBe(1);

    const passing = stubServer({ status: 'done', passed: true, rawBody: null });
    const good = await runCliAsync(['verify', 't_1', '--json'], envFor(passing.port ?? 0));
    expect(good.exitCode, good.stdout + good.stderr).toBe(0);
  });

  test('raw sends the exact tokens and keeps a non-zero tool exit at exit 0', async () => {
    const state: StubState = { status: 'done', passed: true, rawBody: null };
    const server = stubServer(state);
    const result = await runCliAsync(
      ['raw', '--json', '--', '-i', 'a b.mp4', '-c:v', 'libx264'],
      envFor(server.port ?? 0),
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(state.rawBody).toMatchObject({
      argv: ['-i', 'a b.mp4', '-c:v', 'libx264'],
      dry_run: false,
      timeout: 600,
    });
    const data = genericEnvelopeSchema.parse(JSON.parse(result.stdout)).data as {
      exit_code: number;
    };
    expect(data.exit_code).toBe(1);
  });

  test('raw rejects mixed argv sources before any request', async () => {
    const state: StubState = { status: 'done', passed: true, rawBody: null };
    const server = stubServer(state);
    const result = await runCliAsync(
      ['raw', '--from-task', 't_1', '--argv', '["-version"]', '--json'],
      envFor(server.port ?? 0),
    );
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.error?.code).toBe('parameter_invalid');
    expect(state.rawBody).toBeNull();
  });

  test('raw sends --from-task and --dry-run as request fields', async () => {
    const state: StubState = { status: 'done', passed: true, rawBody: null };
    const server = stubServer(state);
    const result = await runCliAsync(
      ['raw', '--from-task', 't_1', '--dry-run', '--json'],
      envFor(server.port ?? 0),
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(state.rawBody).toEqual({ from_task: 't_1', dry_run: true, timeout: 600 });
  });

  test('raw accepts the --argv JSON form', async () => {
    const state: StubState = { status: 'done', passed: true, rawBody: null };
    const server = stubServer(state);
    const result = await runCliAsync(
      ['raw', '--argv', '["-version","-hide_banner"]', '--json'],
      envFor(server.port ?? 0),
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(state.rawBody).toMatchObject({ argv: ['-version', '-hide_banner'] });
  });
});
