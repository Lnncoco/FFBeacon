/**
 * The single process helper used by probe and thumbnail extraction. Output is
 * captured, stderr is reduced to a tail, and a timeout kills the child so a
 * malformed file cannot wedge the local service.
 */
export interface ProcessResult {
  exitCode: number;
  stdout: Uint8Array;
  stderrTail: string;
  timedOut: boolean;
  spawnError: string | null;
}

const STDERR_TAIL_LIMIT = 4096;

export async function runProcess(
  cmd: string[],
  options: { timeoutMs: number },
): Promise<ProcessResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const proc = Bun.spawn({
      cmd,
      stdout: 'pipe',
      stderr: 'pipe',
      signal: controller.signal,
    });
    const [stdout, stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).arrayBuffer(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return {
      exitCode,
      stdout: new Uint8Array(stdout),
      stderrTail: tail(stderrText),
      timedOut: controller.signal.aborted,
      spawnError: null,
    };
  } catch (error) {
    return {
      exitCode: -1,
      stdout: new Uint8Array(),
      stderrTail: tail(error instanceof Error ? error.message : String(error)),
      timedOut: controller.signal.aborted,
      spawnError: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

function tail(text: string): string {
  return text.length <= STDERR_TAIL_LIMIT ? text : text.slice(-STDERR_TAIL_LIMIT);
}

/** POSIX grace between SIGTERM and SIGKILL on the encoder's process group. */
const POSIX_KILL_GRACE_MS = 5000;

/**
 * Kills a process and every child it spawned, without a grace sleep first.
 * POSIX: SIGTERM to the group, wait 5 s, then SIGKILL the group. Windows:
 * `taskkill /T /F` immediately; if taskkill reports a failure the caller's
 * `forceFallback` (usually `proc.kill()`) is used instead.
 *
 * Resolves to whether the process still looks alive afterwards (signal-0
 * check), so the runner can start its own watchdog when a child refuses to die.
 */
export async function killProcessTree(pid: number, options: KillOptions = {}): Promise<boolean> {
  if (pid <= 0) {
    return false;
  }
  if (process.platform === 'win32') {
    let failed = false;
    try {
      const result = Bun.spawnSync({
        cmd: ['taskkill', '/PID', String(pid), '/T', '/F'],
        stdout: 'ignore',
        stderr: 'ignore',
        stdin: 'ignore',
      });
      failed = result.exitCode !== 0;
    } catch {
      // taskkill itself could not run: fall back to the direct kill.
      failed = true;
    }
    if (failed) {
      options.forceFallback?.();
    }
    return isProcessAlive(pid);
  }

  await signalGroup(pid, 'SIGTERM');
  await sleep(POSIX_KILL_GRACE_MS);
  await signalGroup(pid, 'SIGKILL');
  return isProcessAlive(pid);
}

export interface KillOptions {
  /** Last resort when the platform helper failed on its own. */
  forceFallback?: () => void;
}

/** Signal-0 liveness probe; EPERM still means the pid exists. */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code === 'EPERM'
      : false;
  }
}

async function signalGroup(pid: number, signal: NodeJS.Signals): Promise<void> {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already exited.
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
