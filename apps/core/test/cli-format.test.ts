import { describe, expect, test } from 'bun:test';
import type { TaskSummary } from '@ffbeacon/contract';
import {
  dimensions,
  formatBitrate,
  formatBytes,
  formatDuration,
  formatProgress,
  valueOrDash,
} from '../src/cli/format';

function summary(overrides: Partial<TaskSummary>): TaskSummary {
  return {
    id: 't_1',
    seq: 1,
    kind: 'trial',
    status: 'running',
    terminal: false,
    next_action: 'wait',
    group_id: 'g_1',
    source_name: 'a.mp4',
    output_name: 'a.mp4',
    params_label: 'H.264 · CRF 23',
    progress: null,
    phase: null,
    speed: null,
    eta_seconds: null,
    output_bytes: null,
    ssim: null,
    error_code: null,
    created_by: 'cli',
    created_at: '2026-01-01T00:00:00.000Z',
    finished_at: null,
    pinned: false,
    ...overrides,
  };
}

describe('CLI text formatters', () => {
  test('dimensions and progress are honest about unknown values', () => {
    expect(dimensions(1920, 1080)).toBe('1920x1080');
    expect(dimensions(null, 1080)).toBe('-');
    expect(formatProgress(summary({ status: 'done', terminal: true, next_action: null }))).toBe(
      '100%',
    );
    expect(formatProgress(summary({ progress: null }))).toBe('-');
    expect(formatProgress(summary({ progress: 0.426 }))).toBe('43%');
  });

  test('durations, bytes and bitrates use fixed CLI units', () => {
    expect(formatDuration(1500)).toBe('1.500s');
    expect(formatDuration(null)).toBe('-');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5.0 GB');
    expect(formatBytes(null)).toBe('-');
    expect(formatBitrate(8_000_000)).toBe('8000 kbps');
    expect(formatBitrate(null)).toBe('-');
  });

  test('missing values print as a single dash', () => {
    expect(valueOrDash(null)).toBe('-');
    expect(valueOrDash(undefined)).toBe('-');
    expect(valueOrDash('')).toBe('-');
    expect(valueOrDash(0)).toBe('0');
  });
});
