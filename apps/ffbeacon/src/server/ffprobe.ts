import { type ProcessResult, runProcess } from './process';

export interface ProbeRunResult {
  ok: boolean;
  exitCode: number;
  json: unknown | null;
  stderrTail: string;
  timedOut: boolean;
}

/** Runs ffprobe for JSON metadata. Never throws for a failed probe. */
export async function runFfprobe(
  ffprobePath: string,
  filePath: string,
  timeoutMs = 20_000,
): Promise<ProbeRunResult> {
  const result: ProcessResult = await runProcess(
    [
      ffprobePath,
      '-hide_banner',
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      '-i',
      filePath,
    ],
    { timeoutMs },
  );

  if (result.exitCode !== 0) {
    return {
      ok: false,
      exitCode: result.exitCode,
      json: null,
      stderrTail: result.stderrTail,
      timedOut: result.timedOut,
    };
  }

  try {
    return {
      ok: true,
      exitCode: 0,
      json: JSON.parse(new TextDecoder().decode(result.stdout)),
      stderrTail: result.stderrTail,
      timedOut: false,
    };
  } catch {
    return {
      ok: false,
      exitCode: 0,
      json: null,
      stderrTail: result.stderrTail,
      timedOut: false,
    };
  }
}
