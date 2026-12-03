import { describe, expect, test } from 'bun:test';
import type { TaskSummary } from '@ffbeacon/contract';
import { orderGroupTasks } from '../src/hooks/useTaskGroup';

function summary(id: string, createdAt: string): TaskSummary {
  return {
    id,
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
    output_bytes: 1,
    ssim: null,
    error_code: null,
    created_by: 'cli',
    created_at: createdAt,
    finished_at: null,
    pinned: false,
  };
}

describe('group comparison order', () => {
  test('sorts by creation time, then id, without mutating the input', () => {
    const rows = [
      summary('t_b', '2026-01-02T00:00:00.000Z'),
      summary('t_a', '2026-01-01T00:00:00.000Z'),
      summary('t_c', '2026-01-01T00:00:00.000Z'),
    ];
    expect(orderGroupTasks(rows).map((row) => row.id)).toEqual(['t_a', 't_c', 't_b']);
    expect(rows.map((row) => row.id)).toEqual(['t_b', 't_a', 't_c']);
  });
});
