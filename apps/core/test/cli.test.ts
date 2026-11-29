import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  BUILTIN_PRESETS,
  DEFAULT_CONFIG,
  doctorDataSchema,
  ENVELOPE_SCHEMA_VERSION,
  genericEnvelopeSchema,
  okEnvelope,
  PARAMS_CONTRACT,
  presetListDataSchema,
  schemaDataSchema,
  settingsViewSchema,
} from '@ffbeacon/contract';

const appRoot = join(import.meta.dir, '..');
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

function runCli(args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync({
    cmd: [process.execPath, 'run', 'src/main.ts', ...args],
    cwd: appRoot,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1', ...env },
  });
  return {
    exitCode: result.exitCode,
    stdout: new TextDecoder().decode(result.stdout),
    stderr: new TextDecoder().decode(result.stderr),
  };
}

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('schema CLI', () => {
  test('non-TTY defaults to a parseable JSON envelope', () => {
    const result = runCli(['schema']);
    expect(result.exitCode).toBe(0);

    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    const data = schemaDataSchema.parse(envelope.data);
    expect(data.commands.map((spec) => spec.name)).toEqual([
      'serve',
      'info',
      'schema',
      'config',
      'doctor',
      'guide',
      'probe',
      'inspect',
      'status',
      'show',
      'presets',
      'suggest',
      'trial',
      'render',
      'cancel',
      'log',
      'wait',
      'verify',
      'raw',
    ]);
    expect(data.params_contract).toBe(PARAMS_CONTRACT);
    for (const command of data.commands) {
      expect(command).toHaveProperty('writes');
      expect(command).toHaveProperty('executes');
      expect(command).toHaveProperty('requires_confirmation');
      expect(command).toHaveProperty('human_only');
      expect(command).toHaveProperty('dangerous');
    }
    // The deprecated REST mirror is gone: `schema` is a local command.
    expect(data.commands.find((command) => command.name === 'schema')?.rest).toEqual([]);
  });

  test('--command filters and stays source-aligned with the CLI flags', () => {
    const result = runCli(['schema', '--command', 'serve']);
    expect(result.exitCode).toBe(0);
    const data = schemaDataSchema.parse(
      genericEnvelopeSchema.parse(JSON.parse(result.stdout)).data,
    );
    expect(data.commands).toHaveLength(1);
    expect(data.commands[0]?.args.map((arg) => arg.name)).toEqual(['port', 'open', 'portable']);
  });

  test('schema exposes the exact CLI flag for snake_case option names', () => {
    const result = runCli(['schema', '--command', 'trial']);
    expect(result.exitCode).toBe(0);
    const data = schemaDataSchema.parse(
      genericEnvelopeSchema.parse(JSON.parse(result.stdout)).data,
    );
    const arg = data.commands[0]?.args.find((value) => value.name === 'params_file');
    expect(arg?.flag).toBe('--params-file');
  });

  test('unknown --command exits 1 with parameter_invalid', () => {
    const result = runCli(['schema', '--command', 'made_up']);
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('parameter_invalid');
  });

  test('help lists the implemented commands', () => {
    const result = runCli(['--help']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('serve');
    expect(result.stdout).toContain('info');
    expect(result.stdout).toContain('schema');
    expect(result.stdout).toContain('--json');
  });

  test('config path resolves the data directory without a server', () => {
    const lad = tempDir('ffbeacon-lad-');
    const result = runCli(['config', 'path'], { LOCALAPPDATA: lad });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe(join(lad, 'FFBeacon', 'config.json'));
  });

  test('`help` is a command, not an unknown command', () => {
    const result = runCli(['help']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: ffbeacon');
    expect(result.stdout).toContain('serve');
    expect(result.stdout).toContain('help [command]');
  });

  test('`help <command>` prints the subcommand usage', () => {
    const result = runCli(['help', 'serve']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: ffbeacon serve');
    expect(result.stdout).toContain('--port');
  });

  test('a global --json before the subcommand still parses', () => {
    const result = runCli(['--json', 'schema']);
    expect(result.exitCode).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
  });

  test('usage errors exit 1 with the unified envelope on stdout', () => {
    const result = runCli(['serve', '--port', 'not-a-number']);
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('parameter_invalid');
    expect(envelope.data).toBeNull();
    expect(result.stderr).toContain('Expected an integer');
  });
});

describe('unknown command', () => {
  test('prints only an envelope on stdout and exits 1', () => {
    const result = runCli(['frobnicate', '--json']);
    expect(result.exitCode).toBe(1);

    // stdout is exactly one JSON envelope; commander's raw text stays on stderr.
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('parameter_invalid');
    expect(envelope.error?.details.reason).toBe('unknown_command');
    expect(envelope.error?.message).not.toContain('frobnicate');
    expect(envelope.data).toBeNull();
  });

  test('unknown options use the same envelope', () => {
    const result = runCli(['serve', '--bogus', '--json']);
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.error?.code).toBe('parameter_invalid');
    expect(envelope.error?.message).not.toContain('--bogus');
  });

  test('an unknown option value is not mistaken for a subcommand', () => {
    const result = runCli(['--port', '48102', 'serve']);
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('parameter_invalid');
    // The real fault is the unknown global option, not a phantom subcommand.
    expect(envelope.error?.details.reason).toBe('commander.unknownOption');
    expect(result.stderr).toContain("unknown option '--port'");
  });
});

describe('probe / status / show against FFBEACON_SERVER', () => {
  async function runCliAsync(args: string[], env: Record<string, string> = {}) {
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

  const facts = {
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

  let lastProbeBody: unknown = null;
  let lastTaskQuery = '';
  let lastDoctorQuery = '';

  function stubServer(): { port: number; cleanup: () => void } {
    let boundPort = 0;
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        // Discovery reads the public info shape without a token; everything
        // else needs the Bearer token from server.json.
        if (url.pathname === '/api/info') {
          return Response.json(
            okEnvelope({
              version: '0.2.0',
              schema: ENVELOPE_SCHEMA_VERSION,
              params_contract: PARAMS_CONTRACT,
              web_assets: true,
              server: {
                url: `http://127.0.0.1:${boundPort}`,
                port: boundPort,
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
        if (url.pathname === '/api/probe' && request.method === 'POST') {
          lastProbeBody = await request.json();
          return Response.json(okEnvelope({ media_id: 'm_1', cached: false, facts }));
        }
        if (url.pathname === '/api/tasks') {
          lastTaskQuery = url.search;
          return Response.json(
            okEnvelope({
              next_seq: 3,
              has_more: false,
              tasks: [
                {
                  id: 't_1',
                  seq: 3,
                  kind: 'trial',
                  status: 'draft',
                  terminal: false,
                  next_action: 'confirm',
                  group_id: 'g_1',
                  source_name: 'a.mp4',
                  output_name: null,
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
                },
              ],
            }),
          );
        }
        if (url.pathname === '/api/tasks/t_1') {
          return Response.json(
            okEnvelope({
              summary: {
                id: 't_1',
                seq: 3,
                kind: 'trial',
                status: 'draft',
                terminal: false,
                next_action: 'confirm',
                group_id: 'g_1',
                source_name: 'a.mp4',
                output_name: null,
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
              },
              media: null,
              output_media: null,
              params: null,
              params_hash: null,
              params_contract: null,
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
              derived_params_hash: null,
            }),
          );
        }
        if (url.pathname === '/api/doctor') {
          lastDoctorQuery = url.search;
          return Response.json(
            okEnvelope({
              ffmpeg: { path: 'C:/ffmpeg/bin/ffmpeg.exe', version: '9.0' },
              os: 'win32-x64',
              capability_digest: 'a'.repeat(64),
              verified_at: '2026-11-28T00:00:00.000Z',
              expires_at: '2026-11-29T00:00:00.000Z',
              cached: false,
              hwaccels: ['cuda'],
              encoders: [
                {
                  name: 'libx264',
                  codec: 'h264',
                  hwaccel: 'none',
                  present: true,
                  verified: true,
                  quality_option: '-crf',
                  quality_range: { min: 0, max: 51 },
                  speed_map: {
                    fastest: 'ultrafast',
                    fast: 'veryfast',
                    medium: 'medium',
                    slow: 'slow',
                    slowest: 'veryslow',
                  },
                  containers: ['mp4', 'mkv'],
                  error: null,
                },
              ],
              filters: [
                { name: 'scale', present: true },
                { name: 'setsar', present: true },
                { name: 'fps', present: true },
              ],
            }),
          );
        }
        if (url.pathname === '/api/settings') {
          return Response.json(
            okEnvelope({
              path: 'C:/data/FFBeacon/config.json',
              schema: 1,
              ffmpeg: { path: null, ffprobe_path: null },
              execution: {
                trial_concurrency: DEFAULT_CONFIG.execution.trial_concurrency,
                render_concurrency: DEFAULT_CONFIG.execution.render_concurrency,
                max_temp_bytes: DEFAULT_CONFIG.execution.max_temp_bytes,
              },
              output: { default_dir: null },
              warnings: [],
            }),
          );
        }
        if (url.pathname === '/api/presets') {
          return Response.json(
            okEnvelope({
              presets: BUILTIN_PRESETS.map((preset) => ({
                id: preset.id,
                name: preset.name,
                description: preset.description,
                builtin: true,
                params: preset.params,
              })),
            }),
          );
        }
        return Response.json(
          {
            schema: 1,
            ok: false,
            data: null,
            warnings: [],
            error: {
              code: 'not_found',
              message: 'The requested task does not exist.',
              hint: 'Check the id.',
              details: { reason: 'task_not_found' },
            },
          },
          { status: 404 },
        );
      },
    });
    boundPort = server.port ?? 0;
    cleanups.push(() => server.stop(true));
    return { port: boundPort, cleanup: () => server.stop(true) };
  }

  function envFor(port: number): { LOCALAPPDATA: string; FFBEACON_SERVER: string } {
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

  test('probe prints ProbeData and forwards path and refresh', async () => {
    const stub = stubServer();
    lastProbeBody = null;
    const result = await runCliAsync(
      ['probe', 'D:\\v\\a.mp4', '--refresh', '--json'],
      envFor(stub.port),
    );
    expect(result.exitCode).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    expect((envelope.data as { media_id: string }).media_id).toBe('m_1');
    expect(lastProbeBody).toEqual({ path: 'D:\\v\\a.mp4', refresh: true });
  });

  test('probe resolves a relative path against the CLI cwd, not the server cwd', async () => {
    const stub = stubServer();
    lastProbeBody = null;
    const result = await runCliAsync(['probe', 'clips/a.mp4', '--json'], envFor(stub.port));
    expect(result.exitCode).toBe(0);
    expect(lastProbeBody).toEqual({
      path: resolve(appRoot, 'clips/a.mp4'),
      refresh: false,
    });
  });

  test('probe without a path is a usage error, not a request', async () => {
    const result = await runCliAsync(['probe', '--json']);
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.error?.code).toBe('parameter_invalid');
  });

  test('status forwards filters and prints the page', async () => {
    const stub = stubServer();
    lastTaskQuery = '';
    const result = await runCliAsync(
      ['status', '--kind', 'trial', '--limit', '5', '--json'],
      envFor(stub.port),
    );
    expect(result.exitCode).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    expect((envelope.data as { next_seq: number }).next_seq).toBe(3);
    const params = new URLSearchParams(lastTaskQuery);
    expect(params.get('kind')).toBe('trial');
    expect(params.get('limit')).toBe('5');
  });

  test('status rejects an unknown --kind before any request', async () => {
    const stub = stubServer();
    const result = await runCliAsync(['status', '--kind', 'preview', '--json'], envFor(stub.port));
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.error?.code).toBe('parameter_invalid');
    expect(result.stderr).toContain('trial');
  });

  test('show prints TaskDetail and maps not_found to exit code 2', async () => {
    const stub = stubServer();
    const found = await runCliAsync(['show', 't_1', '--json'], envFor(stub.port));
    expect(found.exitCode).toBe(0);
    const detail = genericEnvelopeSchema.parse(JSON.parse(found.stdout));
    expect(detail.ok).toBe(true);
    expect((detail.data as { summary: { id: string } }).summary.id).toBe('t_1');

    const missing = await runCliAsync(['show', 't_missing', '--json'], envFor(stub.port));
    expect(missing.exitCode).toBe(2);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(missing.stdout));
    expect(envelope.error?.code).toBe('not_found');
  });

  test('presets prints the saved presets including the seed rows', async () => {
    const stub = stubServer();
    const result = await runCliAsync(['presets', '--json'], envFor(stub.port));
    expect(result.exitCode).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    const data = presetListDataSchema.parse(envelope.data);
    expect(data.presets.map((preset) => preset.name)).toEqual(
      BUILTIN_PRESETS.map((preset) => preset.name),
    );
    expect(data.presets.every((preset) => preset.builtin)).toBe(true);
  });

  test('doctor prints the verified snapshot and forwards --refresh', async () => {
    const stub = stubServer();
    const result = await runCliAsync(['doctor', '--refresh', '--json'], envFor(stub.port));
    expect(result.exitCode).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    const data = doctorDataSchema.parse(envelope.data);
    expect(data.encoders[0]).toMatchObject({ name: 'libx264', verified: true });
    expect(lastDoctorQuery).toBe('?refresh=1');
  });

  test('config get prints the safe settings view', async () => {
    const stub = stubServer();
    const result = await runCliAsync(['config', '--json'], envFor(stub.port));
    expect(result.exitCode).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    const view = settingsViewSchema.parse(envelope.data);
    expect(view.execution).toEqual({
      trial_concurrency: DEFAULT_CONFIG.execution.trial_concurrency,
      render_concurrency: DEFAULT_CONFIG.execution.render_concurrency,
      max_temp_bytes: DEFAULT_CONFIG.execution.max_temp_bytes,
    });
    expect(view.output.default_dir).toBeNull();
  });

  test('an unauthorized stub is reported without hiding the exit code', async () => {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => {
        const url = new URL(request.url);
        if (url.pathname === '/api/info') {
          return Response.json(
            okEnvelope({
              version: '0.2.0',
              schema: ENVELOPE_SCHEMA_VERSION,
              params_contract: PARAMS_CONTRACT,
              web_assets: true,
              server: {
                url: `http://127.0.0.1:${url.port}`,
                port: Number(url.port),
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
      },
    });
    cleanups.push(() => server.stop(true));
    const result = await runCliAsync(['status', '--json'], envFor(server.port ?? 0));
    expect(result.exitCode).toBe(1);
    expect(genericEnvelopeSchema.parse(JSON.parse(result.stdout)).error?.code).toBe('unauthorized');
  });
});

describe('info discovery against FFBEACON_SERVER', () => {
  // The stub lives in this process, so the CLI must not block the event loop
  // with spawnSync while the stub has to answer.
  async function runCliAsync(args: string[], env: Record<string, string> = {}) {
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

  function stubServer(token: string) {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => {
        const url = new URL(request.url);
        if (url.pathname !== '/api/info') {
          return new Response('nope', { status: 404 });
        }
        const port = Number(url.port);
        const publicData = {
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
          ffmpeg: { present: true, version: '7.1' },
          config: { warnings: [], documents: DEFAULT_CONFIG.documents },
        };
        if (url.searchParams.get('full') !== '1') {
          return Response.json(okEnvelope(publicData));
        }
        if (request.headers.get('authorization') !== `Bearer ${token}`) {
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
        return Response.json(
          okEnvelope({
            ...publicData,
            seq: 0,
            ffmpeg: { path: 'C:/stub/ffmpeg.exe', version: '7.1', ffprobe: 'C:/stub/ffprobe.exe' },
            config: {
              path: 'C:/stub/config.json',
              warnings: [],
              documents: DEFAULT_CONFIG.documents,
            },
            data_dir: 'C:/stub',
          }),
        );
      },
    });
    cleanups.push(() => server.stop(true));
    return server;
  }

  test('uses the token from a server.json that matches the env URL', async () => {
    const lad = tempDir('ffbeacon-lad-');
    const server = stubServer('stub-token');
    const dataDir = join(lad, 'FFBeacon');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(
      join(dataDir, 'server.json'),
      JSON.stringify({
        schema: 1,
        port: server.port,
        token: 'stub-token',
        pid: 4242,
        boot_id: 'stub-boot',
        started_at: '2026-11-19T00:00:00.000Z',
        version: '0.2.0',
        params_contract: 1,
      }),
    );

    const result = await runCliAsync(['info', '--json'], {
      LOCALAPPDATA: lad,
      FFBEACON_SERVER: `127.0.0.1:${server.port}`,
    });
    expect(result.exitCode).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    expect((envelope.data as { data_dir?: string }).data_dir).toBe('C:/stub');
  });

  test('fails explicitly when no server.json matches the env URL', async () => {
    const lad = tempDir('ffbeacon-lad-');
    const server = stubServer('stub-token');

    const result = await runCliAsync(['info', '--json'], {
      LOCALAPPDATA: lad,
      FFBEACON_SERVER: `127.0.0.1:${server.port}`,
    });
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(false);
    expect(envelope.error?.code).toBe('unauthorized');
    expect(envelope.error?.details.source).toBe('env');
  });

  test('reports server_unreachable when nothing listens on the env URL', async () => {
    const lad = tempDir('ffbeacon-lad-');
    const result = await runCliAsync(['info', '--json'], {
      LOCALAPPDATA: lad,
      FFBEACON_SERVER: '127.0.0.1:1',
    });
    expect(result.exitCode).toBe(3);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.error?.code).toBe('server_unreachable');
  });

  test('a global --json before the subcommand is not a command', async () => {
    const lad = tempDir('ffbeacon-lad-');
    const result = await runCliAsync(['--json', 'info'], {
      LOCALAPPDATA: lad,
      FFBEACON_SERVER: '127.0.0.1:1',
    });
    // Discovery runs normally; the failure is the missing server, not parsing.
    expect(result.exitCode).toBe(3);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.error?.code).toBe('server_unreachable');
  });
});

describe('trial / cancel / log against FFBEACON_SERVER', () => {
  async function runCliAsync(args: string[], env: Record<string, string> = {}) {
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

  interface StubState {
    trialBody: unknown;
    renderBody: unknown;
    logQuery: string;
    cancelPaths: string[];
  }

  function unauthorized() {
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

  function notFound() {
    return Response.json(
      {
        schema: 1,
        ok: false,
        data: null,
        warnings: [],
        error: {
          code: 'not_found',
          message: 'The requested task does not exist.',
          hint: 'Check the id.',
          details: { reason: 'task_not_found' },
        },
      },
      { status: 404 },
    );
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
          return unauthorized();
        }
        if (url.pathname === '/api/trial' && request.method === 'POST') {
          state.trialBody = await request.json();
          return Response.json(
            okEnvelope({
              media_id: 'm_1',
              group_id: 'g_1',
              tasks: [{ id: 't_new', status: 'queued', reused_from: null }],
            }),
          );
        }
        if (url.pathname === '/api/render' && request.method === 'POST') {
          state.renderBody = await request.json();
          return Response.json(
            okEnvelope({
              id: 't_render',
              status: 'draft',
              media_id: 'm_1',
              group_id: 'g_1',
              params_hash: 'f'.repeat(64),
              params_contract: 1,
              output: 'D:\\clips\\a.ffbeacon.mp4',
              derived_from: null,
              derived_params_hash: null,
            }),
            { status: 201 },
          );
        }
        const cancelMatch = /^\/api\/tasks\/([^/]+)\/cancel$/.exec(url.pathname);
        if (cancelMatch && request.method === 'POST') {
          const id = decodeURIComponent(cancelMatch[1] as string);
          state.cancelPaths.push(url.pathname);
          if (id === 't_missing') {
            return notFound();
          }
          return Response.json(okEnvelope({ tasks: [{ id, status: 'canceled' }] }));
        }
        const logMatch = /^\/api\/tasks\/([^/]+)\/log$/.exec(url.pathname);
        if (logMatch) {
          const id = decodeURIComponent(logMatch[1] as string);
          state.logQuery = url.search;
          if (id === 't_missing') {
            return notFound();
          }
          if (url.searchParams.get('cursor') === 'bad') {
            return Response.json(
              {
                schema: 1,
                ok: false,
                data: null,
                warnings: [],
                error: {
                  code: 'parameter_invalid',
                  message: 'The log cursor is not valid.',
                  hint: 'Pass back the cursor.',
                  details: {},
                },
              },
              { status: 400 },
            );
          }
          return Response.json(
            okEnvelope({ lines: ['frame= 1', 'frame= 2'], cursor: 'MA', eof: true }),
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

  function freshState(): StubState {
    return { trialBody: null, renderBody: null, logQuery: '', cancelPaths: [] };
  }

  test('trial resolves --source and a BOM params file, then prints the queue result', async () => {
    const state = freshState();
    const server = stubServer(state);
    const paramsFile = join(tempDir('ffbeacon-params-'), 'p.json');
    writeFileSync(
      paramsFile,
      '\ufeff{"video":{"codec":"h264","quality":20},"audio":{"mode":"none"}}',
    );

    const result = await runCliAsync(
      ['trial', '--source', 'clips/a.mp4', '--params-file', paramsFile, '--json'],
      envFor(server.port ?? 0),
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    expect((envelope.data as { tasks: Array<{ id: string }> }).tasks[0]?.id).toBe('t_new');

    const body = state.trialBody as { source: string; params: unknown; dedupe: boolean };
    expect(body.source).toBe(resolve(appRoot, 'clips/a.mp4'));
    expect(body.params).toEqual({ video: { codec: 'h264', quality: 20 }, audio: { mode: 'none' } });
    expect(body.dedupe).toBe(true);
  });

  test('trial rejects a mixed --media/--source pair before any request', async () => {
    const state = freshState();
    const server = stubServer(state);
    const result = await runCliAsync(
      ['trial', '--media', 'm_1', '--source', 'a.mp4', '--preset', 'web-1080p', '--json'],
      envFor(server.port ?? 0),
    );
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.error?.code).toBe('parameter_invalid');
    expect(state.trialBody).toBeNull();
  });

  test('render resolves --source/--output against the CLI cwd and prints the draft', async () => {
    const state = freshState();
    const server = stubServer(state);

    const result = await runCliAsync(
      [
        'render',
        '--source',
        'clips/a.mp4',
        '--preset',
        'web-1080p',
        '--output',
        'out/final.mp4',
        '--json',
      ],
      envFor(server.port ?? 0),
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    expect((envelope.data as { id: string }).id).toBe('t_render');

    const body = state.renderBody as {
      source: string;
      output: string;
      preset: string;
      overwrite: boolean;
    };
    expect(body.source).toBe(resolve(appRoot, 'clips/a.mp4'));
    expect(body.output).toBe(resolve(appRoot, 'out/final.mp4'));
    expect(body.preset).toBe('web-1080p');
    expect(body.overwrite).toBe(false);
  });

  test('render rejects --from-trial with inline params before any request', async () => {
    const state = freshState();
    const server = stubServer(state);
    const result = await runCliAsync(
      ['render', '--from-trial', 't_1', '--params', '{"video":{"codec":"h264"}}', '--json'],
      envFor(server.port ?? 0),
    );
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.error?.code).toBe('parameter_invalid');
    expect(state.renderBody).toBeNull();
  });

  test('cancel merges one answer per id and maps a missing id to exit code 2', async () => {
    const state = freshState();
    const server = stubServer(state);

    const ok = await runCliAsync(['cancel', 't_1', 't_2', '--json'], envFor(server.port ?? 0));
    expect(ok.exitCode, ok.stdout + ok.stderr).toBe(0);
    const data = genericEnvelopeSchema.parse(JSON.parse(ok.stdout)).data as {
      tasks: Array<{ id: string; status: string }>;
    };
    expect(data.tasks).toEqual([
      { id: 't_1', status: 'canceled' },
      { id: 't_2', status: 'canceled' },
    ]);
    expect(state.cancelPaths).toEqual(['/api/tasks/t_1/cancel', '/api/tasks/t_2/cancel']);

    const missing = await runCliAsync(['cancel', 't_missing', '--json'], envFor(server.port ?? 0));
    expect(missing.exitCode).toBe(2);
    expect(genericEnvelopeSchema.parse(JSON.parse(missing.stdout)).error?.code).toBe('not_found');
  });

  test('log forwards tail and cursor and prints the next cursor', async () => {
    const state = freshState();
    const server = stubServer(state);

    const json = await runCliAsync(
      ['log', 't_1', '--tail', '5', '--json'],
      envFor(server.port ?? 0),
    );
    expect(json.exitCode).toBe(0);
    expect(new URLSearchParams(state.logQuery).get('tail')).toBe('5');

    const next = await runCliAsync(
      ['log', 't_1', '--cursor', 'MA', '--json'],
      envFor(server.port ?? 0),
    );
    expect(new URLSearchParams(state.logQuery).get('cursor')).toBe('MA');
    expect(next.exitCode).toBe(0);
    const data = genericEnvelopeSchema.parse(JSON.parse(next.stdout)).data as {
      lines: string[];
      cursor: string;
      eof: boolean;
    };
    expect(data).toEqual({ lines: ['frame= 1', 'frame= 2'], cursor: 'MA', eof: true });
  });

  test('log maps an unknown task to 2 and an invalid cursor to 1', async () => {
    const state = freshState();
    const server = stubServer(state);

    const missing = await runCliAsync(['log', 't_missing', '--json'], envFor(server.port ?? 0));
    expect(missing.exitCode).toBe(2);

    const invalid = await runCliAsync(
      ['log', 't_1', '--cursor', 'bad', '--json'],
      envFor(server.port ?? 0),
    );
    expect(invalid.exitCode).toBe(1);
    expect(genericEnvelopeSchema.parse(JSON.parse(invalid.stdout)).error?.code).toBe(
      'parameter_invalid',
    );
  });
});

describe('guide CLI', () => {
  test('prints every embedded section by default', () => {
    const result = runCli(['guide']);
    expect(result.exitCode).toBe(0);
    for (const section of [
      'codecs',
      'quality',
      'speed',
      'containers',
      'hdr',
      'audio',
      'subtitles',
      'troubleshooting',
    ]) {
      expect(result.stdout).toContain(`# ffmpeg guide: ${section}`);
    }
  });

  test('--section filters, is repeatable, and JSON mode wraps the content', () => {
    const result = runCli(['guide', '--section', 'hdr', '--section', 'speed', '--json']);
    expect(result.exitCode).toBe(0);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.ok).toBe(true);
    const data = envelope.data as { sections: Record<string, string> };
    expect(Object.keys(data.sections)).toEqual(['hdr', 'speed']);
    expect(data.sections.hdr).toContain('HDR');
  });

  test('an unknown section exits 1 with parameter_invalid', () => {
    const result = runCli(['guide', '--section', 'made_up', '--json']);
    expect(result.exitCode).toBe(1);
    const envelope = genericEnvelopeSchema.parse(JSON.parse(result.stdout));
    expect(envelope.error?.code).toBe('parameter_invalid');
  });
});
