import type { TaskSummary } from '@ffbeacon/contract';

/** Plain-text formatters shared by CLI printers; no IO, safe to unit test. */

export function dimensions(width: number | null, height: number | null): string {
  if (width === null || height === null) {
    return '-';
  }
  return `${width}x${height}`;
}

export function formatProgress(task: TaskSummary): string {
  if (task.status === 'done') {
    return '100%';
  }
  if (task.progress === null) {
    return '-';
  }
  return `${Math.round(Math.max(0, Math.min(1, task.progress)) * 100)}%`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) {
    return '-';
  }
  return `${(ms / 1000).toFixed(3)}s`;
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) {
    return '-';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[unit]}`;
}

export function formatBitrate(bits: number | null): string {
  if (bits === null) {
    return '-';
  }
  return `${Math.round(bits / 1000)} kbps`;
}

export function valueOrDash(value: string | number | null | undefined): string {
  return value === null || value === undefined || value === '' ? '-' : String(value);
}
