import {
  type ErrorCode,
  type ErrorInfo,
  errorEnvelope,
  okEnvelope,
  type Warning,
} from '@ffbeacon/contract';

/** JSON is the default whenever stdout is piped, so agents need no flag. */
export function isJsonOutput(forceJson: boolean): boolean {
  return forceJson || !process.stdout.isTTY;
}

export function writeJsonEnvelope<T>(data: T, warnings: Warning[] = []): void {
  process.stdout.write(`${JSON.stringify(okEnvelope(data, warnings))}\n`);
}

export function writeJsonError(error: ErrorInfo, warnings: Warning[] = []): void {
  process.stdout.write(`${JSON.stringify(errorEnvelope(error, warnings))}\n`);
}

export function writeLine(text: string): void {
  process.stdout.write(`${text}\n`);
}

/** Human diagnostics never share stdout with machine data. */
export function logError(text: string): void {
  process.stderr.write(`${text}\n`);
}

export function logInfo(text: string): void {
  process.stderr.write(`${text}\n`);
}

/** docs/spec.md §1.3: the only codes that differ from the generic failure. */
export function exitCodeForError(code: ErrorCode): number {
  switch (code) {
    case 'not_found':
      return 2;
    case 'server_unreachable':
      return 3;
    case 'timeout':
      return 4;
    case 'unknown':
      return 5;
    default:
      return 1;
  }
}

export function formatUptime(seconds: number): string {
  const rounded = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hours > 0) {
    return `${hours}h ${minutes}m ${secs}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${secs}s`;
  }
  return `${secs}s`;
}
