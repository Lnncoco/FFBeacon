import { describe, expect, test } from 'bun:test';
import { mergePageRows, shouldReplacePage } from '../src/lib/taskPage';

const base = {
  currentWindow: true,
  pageMaxSeq: 100,
  lastSeq: 90,
  pageCount: 200,
  knownCount: 200,
};

describe('page replace decision', () => {
  test('a current, newest, equally wide page replaces the list', () => {
    expect(shouldReplacePage(base)).toBe(true);
  });

  test('an older page only merges, never drops rows delivered by the stream', () => {
    expect(shouldReplacePage({ ...base, pageMaxSeq: 89 })).toBe(false);
  });

  test('a narrower page does not shrink a larger list (snapshot case)', () => {
    expect(shouldReplacePage({ ...base, pageCount: 400, knownCount: 5000 })).toBe(false);
  });

  test('a page fetched with a smaller window does not replace', () => {
    expect(shouldReplacePage({ ...base, currentWindow: false })).toBe(false);
  });

  test('an empty page after any known row only merges', () => {
    expect(shouldReplacePage({ ...base, pageCount: 0, pageMaxSeq: 0, lastSeq: 0 })).toBe(false);
  });
});

describe('page merge', () => {
  interface Row {
    id: string;
    seq: number;
    status: string;
  }

  test('a newer stored row wins so polling refreshes status', () => {
    const rows = new Map<string, Row>([['t_1', { id: 't_1', seq: 7, status: 'running' }]]);
    const result = mergePageRows(rows, [{ id: 't_1', seq: 9, status: 'done' }]);
    expect(result).toEqual({ changed: true, maxSeq: 9 });
    expect(rows.get('t_1')?.status).toBe('done');
  });

  test('an older page row never overwrites a newer held row', () => {
    const held = { id: 't_1', seq: 9, status: 'done' };
    const rows = new Map<string, Row>([['t_1', held]]);
    const result = mergePageRows(rows, [{ id: 't_1', seq: 7, status: 'running' }]);
    expect(result).toEqual({ changed: false, maxSeq: 7 });
    expect(rows.get('t_1')).toBe(held);
  });

  test('new ids are added and an unknown page reports no change', () => {
    const rows = new Map<string, Row>();
    expect(mergePageRows(rows, [{ id: 't_2', seq: 3, status: 'queued' }])).toEqual({
      changed: true,
      maxSeq: 3,
    });
    expect(mergePageRows(rows, [])).toEqual({ changed: false, maxSeq: 0 });
  });
});
