import { describe, expect, test } from 'bun:test';
import type { TaskDetail } from '@ffbeacon/contract';
import {
  buildCompareColumns,
  COMPARE_COLUMN_LIMIT,
  type CompareEntry,
  orderCompareEntries,
} from '../src/lib/compare';

const params = {
  video: {
    mode: 'encode',
    codec: 'h264',
    hwaccel: 'none',
    quality: 23,
    bitrate: null,
    speed: 'medium',
    resolution: '1080p',
    fps: 30,
    pixel_format: 'yuv420p',
    tonemap: 'auto',
    advanced: {},
  },
  audio: {
    mode: 'encode',
    codec: 'aac',
    bitrate: 128000,
    channels: 'stereo',
    sample_rate: null,
    track: null,
  },
  container: 'mp4',
  faststart: true,
  subtitles: 'none',
  trim: { start_ms: 0, end_ms: null },
  target_size_mb: null,
};

function entry(overrides: Partial<CompareEntry> = {}): CompareEntry {
  return {
    id: 't_1',
    created_at: '2026-01-01T00:00:00.000Z',
    status: 'done',
    kind: 'trial',
    summarySsim: null,
    summaryOutputBytes: null,
    detail: null,
    ...overrides,
  };
}

function detail(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    summary: {
      id: 't_1',
      seq: 1,
      kind: 'trial',
      status: 'done',
      terminal: true,
      next_action: null,
      group_id: 'g_1',
      source_name: 'a.mp4',
      output_name: 'a.mp4',
      params_label: 'H.264 · CRF 23',
      progress: 1,
      phase: null,
      speed: null,
      eta_seconds: null,
      output_bytes: 1024,
      ssim: 0.98,
      error_code: null,
      created_by: 'cli',
      created_at: '2026-01-01T00:00:00.000Z',
      finished_at: '2026-01-01T00:01:00.000Z',
      pinned: false,
    },
    media: null,
    output_media: null,
    params,
    params_hash: 'a'.repeat(64),
    params_contract: 1,
    derived_params_hash: null,
    compiled: null,
    argv: [],
    metrics: {
      output_bytes: 1024,
      bitrate_kbps: 800,
      ssim: 0.98,
      psnr: 44.5,
      reference: {},
      target_hit: null,
      measured_at: '2026-01-01T00:01:00.000Z',
    },
    warnings: [],
    error: null,
    review: { note: null, reviewed_at: null, confirmed_at: null },
    log_tail: [],
    log_path: null,
    source_path: 'D:/a.mp4',
    output_path: 'D:/out/a.mp4',
    overwrite: false,
    derived_from_task_id: null,
    ...overrides,
  } as TaskDetail;
}

describe('compare columns', () => {
  test('orders oldest first and labels by position', () => {
    const rows = orderCompareEntries([
      entry({ id: 't_b', created_at: '2026-01-02T00:00:00.000Z' }),
      entry({ id: 't_a', created_at: '2026-01-01T00:00:00.000Z' }),
    ]);
    expect(rows.map((row) => row.id)).toEqual(['t_a', 't_b']);
    expect(
      buildCompareColumns([
        entry({ id: 't_b', created_at: '2026-01-02T00:00:00.000Z' }),
        entry({ id: 't_a', created_at: '2026-01-01T00:00:00.000Z' }),
      ]).map((column) => column.label),
    ).toEqual(['T1', 'T2']);
  });

  test('never invents metrics when detail is missing', () => {
    const [column] = buildCompareColumns([entry()]);
    expect(column.outputBytes).toBeNull();
    expect(column.ssim).toBeNull();
    expect(column.psnr).toBeNull();
    expect(column.codec).toBeNull();
    expect(column.canDerive).toBe(true);
  });

  test('reads params and metrics from a done trial', () => {
    const [column] = buildCompareColumns([entry({ detail: detail() })]);
    expect(column.codec).toBe('h264');
    expect(column.quality).toBe(23);
    expect(column.videoBitrateKbps).toBeNull();
    expect(column.speed).toBe('medium');
    expect(column.resolution).toBe('1080p');
    expect(column.fps).toBe(30);
    expect(column.audio).toBe('aac 128k');
    expect(column.outputBytes).toBe(1024);
    expect(column.bitrateKbps).toBe(800);
    expect(column.ssim).toBe(0.98);
    expect(column.psnr).toBe(44.5);
    expect(column.canDerive).toBe(true);
  });

  test('carries summary timing and progress until detail loads', () => {
    const [column] = buildCompareColumns([
      entry({
        status: 'running',
        summaryProgress: 0.45,
        summaryFinishedAt: '2026-01-01T00:02:00.000Z',
      }),
    ]);
    expect(column.progress).toBe(0.45);
    expect(column.finishedAt).toBe('2026-01-01T00:02:00.000Z');
    expect(column.errorHint).toBeNull();
  });

  test('does not offer a draft from a running or failed trial', () => {
    expect(buildCompareColumns([entry({ status: 'running' })])[0].canDerive).toBe(false);
    expect(buildCompareColumns([entry({ status: 'failed' })])[0].canDerive).toBe(false);
    expect(buildCompareColumns([entry({ kind: 'render' })])[0].canDerive).toBe(false);
  });

  test('caps the wide view and keeps warning text', () => {
    const many = Array.from({ length: COMPARE_COLUMN_LIMIT + 2 }, (_, index) =>
      entry({
        id: `t_${index}`,
        created_at: `2026-01-01T00:00:0${index}.000Z`,
        detail: detail({
          warnings: [{ code: 'vfr_converted', message: 'VFR converted to CFR' }],
        }),
      }),
    );
    const columns = buildCompareColumns(many);
    expect(columns).toHaveLength(COMPARE_COLUMN_LIMIT);
    expect(columns[0].warnings).toEqual(['VFR converted to CFR']);
  });
});
