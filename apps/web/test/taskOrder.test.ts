import { describe, expect, test } from 'bun:test';
import { sortTaskRows } from '../src/lib/taskOrder';

interface Row {
  id: string;
  created_at: string;
  seq: number;
}

function row(id: string, created_at: string, seq: number): Row {
  return { id, created_at, seq };
}

describe('task row order', () => {
  test('newest creation time comes first regardless of seq churn', () => {
    const rows = [
      row('t_old', '2026-01-01T00:00:00.000Z', 900),
      row('t_new', '2026-01-02T00:00:00.000Z', 1),
    ];
    expect(sortTaskRows(rows).map((item) => item.id)).toEqual(['t_new', 't_old']);
  });

  test('progress seq bumps do not move a row', () => {
    const before = [
      row('t_a', '2026-01-02T00:00:00.000Z', 10),
      row('t_b', '2026-01-01T00:00:00.000Z', 11),
    ];
    const after = [
      row('t_a', '2026-01-02T00:00:00.000Z', 10),
      row('t_b', '2026-01-01T00:00:00.000Z', 999),
    ];
    expect(sortTaskRows(after).map((item) => item.id)).toEqual(
      sortTaskRows(before).map((item) => item.id),
    );
  });

  test('same millisecond creation falls back to id descending', () => {
    const rows = [
      row('t_a', '2026-01-01T00:00:00.000Z', 1),
      row('t_b', '2026-01-01T00:00:00.000Z', 2),
    ];
    expect(sortTaskRows(rows).map((item) => item.id)).toEqual(['t_b', 't_a']);
  });

  test('does not mutate the input array', () => {
    const rows = [
      row('t_a', '2026-01-01T00:00:00.000Z', 1),
      row('t_b', '2026-01-02T00:00:00.000Z', 2),
    ];
    sortTaskRows(rows);
    expect(rows.map((item) => item.id)).toEqual(['t_a', 't_b']);
  });
});
