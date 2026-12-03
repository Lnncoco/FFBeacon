import type { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  type FfmpegInfo,
  type RawData,
  type RawRequest,
  type RawTool,
  rawDataSchema,
  rawToolSchema,
} from '@ffbeacon/contract';
import { AppError } from '../../infra/errors';
import { type ProcessResult, runProcess } from '../../infra/process';
import { getTaskById } from '../repo/tasks';

export interface RawIo {
  run?: (cmd: string[], timeoutMs: number) => Promise<ProcessResult>;
  now?: () => number;
  writeLog?: (path: string, text: string) => void;
  ensureDir?: (path: string) => void;
}

interface RawRuntime {
  run: (cmd: string[], timeoutMs: number) => Promise<ProcessResult>;
  now: () => number;
  writeLog: (path: string, text: string) => void;
  ensureDir: (path: string) => void;
}

function runtimeOf(io: RawIo = {}): RawRuntime {
  return {
    run: io.run ?? ((cmd, timeoutMs) => runProcess(cmd, { timeoutMs })),
    now: io.now ?? Date.now,
    writeLog: io.writeLog ?? ((path, text) => writeFileSync(path, text, 'utf8')),
    ensureDir: io.ensureDir ?? ((path) => mkdirSync(path, { recursive: true })),
  };
}

/**
 * `raw` diagnostic passthrough (interface.md §5.3): executes an exact argv
 * without creating a task. A non-zero exit is data, not an error; only a
 * binary that cannot be started produces an error envelope.
 */
export async function runRaw(
  db: Database,
  dataDir: string,
  ffmpeg: FfmpegInfo,
  input: RawRequest,
  io: RawIo = {},
): Promise<RawData> {
  const runtime = runtimeOf(io);
  const tool: RawTool = rawToolSchema.parse(input.tool ?? 'ffmpeg');
  const tokens = resolveTokens(db, input);
  assertAbsoluteOverride(input.ffmpeg);
  const rawId = `raw_${randomId()}`;

  if (input.dry_run) {
    return rawDataSchema.parse({
      raw_id: rawId,
      tool,
      argv: tokens,
      dry_run: true,
      exit_code: null,
      duration_ms: null,
      timed_out: false,
      log_path: null,
      from_task: input.from_task ?? null,
      stderr_tail: '',
    });
  }

  const binary = resolveBinary(ffmpeg, tool, input.ffmpeg);
  const started = runtime.now();
  const result = await runtime.run([binary, ...tokens], input.timeout * 1000);
  const durationMs = Math.max(0, runtime.now() - started);
  if (result.spawnError !== null && result.exitCode < 0) {
    throw new AppError(
      'ffmpeg_missing',
      'The requested tool could not be started.',
      'Check the configured ffmpeg path (and --ffmpeg), then retry.',
      { tool, reason: result.spawnError },
    );
  }

  const logPath = join(dataDir, 'logs', 'raw', `${rawId}.log`);
  let storedLogPath: string | null = logPath;
  try {
    runtime.ensureDir(join(dataDir, 'logs', 'raw'));
    runtime.writeLog(logPath, renderLog(rawId, BINARY_LABEL[tool], binary, tokens, result));
  } catch {
    // A read-only log dir must not hide a diagnostic that already ran.
    storedLogPath = null;
  }

  return rawDataSchema.parse({
    raw_id: rawId,
    tool,
    argv: tokens,
    dry_run: false,
    exit_code: result.exitCode,
    duration_ms: durationMs,
    timed_out: result.timedOut,
    log_path: storedLogPath,
    from_task: input.from_task ?? null,
    stderr_tail: result.stderrTail,
  });
}

const BINARY_LABEL: Record<RawTool, string> = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };

function resolveTokens(db: Database, input: RawRequest): string[] {
  if (input.from_task !== undefined) {
    const row = getTaskById(db, input.from_task);
    if (!row) {
      throw new AppError(
        'not_found',
        'The task referenced by --from-task does not exist.',
        'Run `ffbeacon status` to list task ids.',
        { reason: 'task_not_found' },
      );
    }
    const tokens = parseTokens(row.argv_json);
    if (tokens === null || tokens.length === 0) {
      throw new AppError(
        'parameter_invalid',
        'That task has no stored command to reproduce.',
        'Use `show <id>` to check the task, or pass tokens after `--`.',
        { fields: [{ field: 'from_task', reason: 'argv_missing' }] },
      );
    }
    return tokens;
  }
  return input.argv ?? [];
}

function assertAbsoluteOverride(override: string | undefined): void {
  if (override === undefined || isAbsolute(override)) {
    return;
  }
  throw new AppError(
    'parameter_invalid',
    'The --ffmpeg path must be absolute.',
    'Pass an absolute path, or omit --ffmpeg to use the configured binary.',
    { fields: [{ field: 'ffmpeg', reason: 'not_absolute' }] },
  );
}

function resolveBinary(ffmpeg: FfmpegInfo, tool: RawTool, override: string | undefined): string {
  if (override !== undefined) {
    return override;
  }
  const path = tool === 'ffprobe' ? ffmpeg.ffprobe : ffmpeg.path;
  if (path === null) {
    throw new AppError(
      'ffmpeg_missing',
      `${BINARY_LABEL[tool]} was not found, so nothing can be run.`,
      'Install ffmpeg/ffprobe, put them under ./bin, or set ffmpeg.path in config.json.',
      { tool },
    );
  }
  return path;
}

function parseTokens(text: string | null): string[] | null {
  if (!text) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

function renderLog(
  rawId: string,
  tool: string,
  binary: string,
  tokens: string[],
  result: ProcessResult,
): string {
  const stdout = new TextDecoder().decode(result.stdout);
  return [
    `# raw ${rawId}`,
    `# tool: ${tool}`,
    `# binary: ${binary}`,
    `# argv: ${JSON.stringify(tokens)}`,
    `# exit_code: ${result.exitCode}${result.timedOut ? ' (timed out)' : ''}`,
    '',
    '--- stdout ---',
    stdout,
    '',
    '--- stderr (tail) ---',
    result.stderrTail,
    '',
  ].join('\n');
}

function randomId(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
}
