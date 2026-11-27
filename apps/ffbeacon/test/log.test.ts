import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { taskLogDataSchema } from '@ffbeacon/contract';
import { withWriteTx } from '../src/server/db';
import { insertTrialTask, type TrialTaskInsert } from '../src/server/repo/tasks';
import { bearer, cleanupAll, type Harness, makeHarness, readEnvelope } from './support';

afterEach(cleanupAll);

function insertTask(harness: Harness, id: string): string {
  const logPath = join(harness.root, 'logs', `${id}.log`);
  mkdirSync(join(harness.root, 'logs'), { recursive: true });
  const row: TrialTaskInsert = {
    id,
    group_id: 'g_log',
    media_id: 'm_log',
    preset_id: null,
    preset_name: null,
    source_path_snapshot: join(harness.root, 'source.mp4'),
    output_path: join(harness.root, 'tmp', 'trials', `${id}.mp4`),
    params_json: '{}',
    params_hash: 'a'.repeat(64),
    params_contract: 1,
    compile_meta_json: '{"duration_ms":1000}',
    argv_json: '[]',
    warnings_json: '[]',
    log_path: logPath,
    created_by: 'cli',
    created_at: '2026-11-19T00:00:00.000Z',
  };
  withWriteTx(harness.ctx.db, (seq) => {
    insertTrialTask(harness.ctx.db, seq, row);
  });
  return logPath;
}

async function readLog(
  harness: Harness,
  id: string,
  query = '',
): Promise<ReturnType<typeof taskLogDataSchema.parse>> {
  const response = await harness.app.request(`/api/tasks/${id}/log${query}`, { headers: bearer });
  const envelope = await readEnvelope(response);
  return taskLogDataSchema.parse(envelope.data);
}

describe('GET /api/tasks/:id/log', () => {
  test('without a cursor returns the tail and the file-size cursor', async () => {
    const harness = makeHarness();
    const logPath = insertTask(harness, 't_log');
    writeFileSync(logPath, 'a\nb\nc\nd\n');

    const data = await readLog(harness, 't_log', '?tail=2');
    expect(data.lines).toEqual(['c', 'd']);
    expect(data.eof).toBe(true);
    expect(typeof data.cursor).toBe('string');

    const all = await readLog(harness, 't_log');
    expect(all.lines).toEqual(['a', 'b', 'c', 'd']);
  });

  test('a cursor reads forward without repeating consumed lines', async () => {
    const harness = makeHarness();
    const logPath = insertTask(harness, 't_grow');
    writeFileSync(logPath, 'line 1\nline 2\n');

    const first = await readLog(harness, 't_grow', `?cursor=${encodeURIComponent('MA')}`);
    expect(first.lines).toEqual(['line 1', 'line 2']);
    expect(first.eof).toBe(true);

    writeFileSync(logPath, 'line 1\nline 2\nline 3\n');
    const second = await readLog(harness, 't_grow', `?cursor=${encodeURIComponent(first.cursor)}`);
    expect(second.lines).toEqual(['line 3']);
    expect(second.eof).toBe(true);

    const empty = await readLog(harness, 't_grow', `?cursor=${encodeURIComponent(second.cursor)}`);
    expect(empty.lines).toEqual([]);
  });

  test('a trailing partial line is held back until it is complete', async () => {
    const harness = makeHarness();
    const logPath = insertTask(harness, 't_partial');
    writeFileSync(logPath, 'done\nframe= 10');

    const partial = await readLog(harness, 't_partial', `?cursor=${encodeURIComponent('MA')}`);
    expect(partial.lines).toEqual(['done']);
    expect(partial.eof).toBe(false);

    writeFileSync(logPath, 'done\nframe= 10\n');
    const complete = await readLog(
      harness,
      't_partial',
      `?cursor=${encodeURIComponent(partial.cursor)}`,
    );
    expect(complete.lines).toEqual(['frame= 10']);
    expect(complete.eof).toBe(true);
  });

  test('a cursor returns the whole backlog, not just the default tail', async () => {
    const harness = makeHarness();
    const logPath = insertTask(harness, 't_backlog');
    const lines = Array.from({ length: 60 }, (_, index) => `frame= ${index} 路径/文件.mp4`);
    writeFileSync(logPath, lines.map((line) => `${line}\n`).join(''));

    const data = await readLog(harness, 't_backlog', `?cursor=${encodeURIComponent('MA')}`);
    expect(data.lines).toEqual(lines);
    expect(data.eof).toBe(true);

    writeFileSync(logPath, `${lines.map((line) => `${line}\n`).join('')}frame= 60 路径/文件.mp4\n`);
    const next = await readLog(harness, 't_backlog', `?cursor=${encodeURIComponent(data.cursor)}`);
    expect(next.lines).toEqual(['frame= 60 路径/文件.mp4']);
    expect(next.eof).toBe(true);
  });

  test('a cursor stays byte-accurate when lines contain non-ASCII text', async () => {
    const harness = makeHarness();
    const logPath = insertTask(harness, 't_utf8');
    const first = '输入：C:\\视频\\样例.mp4\n第二行';
    writeFileSync(logPath, first);

    const data = await readLog(harness, 't_utf8', `?cursor=${encodeURIComponent('MA')}`);
    expect(data.lines).toEqual(['输入：C:\\视频\\样例.mp4']);
    expect(data.eof).toBe(false);

    writeFileSync(logPath, `${first}\n`);
    const next = await readLog(harness, 't_utf8', `?cursor=${encodeURIComponent(data.cursor)}`);
    expect(next.lines).toEqual(['第二行']);
    expect(next.eof).toBe(true);
  });

  test('without a cursor a trailing partial line is not returned', async () => {
    const harness = makeHarness();
    const logPath = insertTask(harness, 't_tail_partial');
    writeFileSync(logPath, 'a\nb\nc');

    const data = await readLog(harness, 't_tail_partial');
    expect(data.lines).toEqual(['a', 'b']);

    writeFileSync(logPath, 'a\nb\nc\n');
    const next = await readLog(
      harness,
      't_tail_partial',
      `?cursor=${encodeURIComponent(data.cursor)}`,
    );
    expect(next.lines).toEqual(['c']);
    expect(next.eof).toBe(true);
  });

  test('an unknown task is not_found', async () => {
    const harness = makeHarness();
    const response = await harness.app.request('/api/tasks/t_missing/log', { headers: bearer });
    expect(response.status).toBe(404);
    const envelope = await readEnvelope(response);
    expect(envelope.error?.code).toBe('not_found');
  });

  test('an invalid cursor and tail are parameter_invalid', async () => {
    const harness = makeHarness();
    const logPath = insertTask(harness, 't_bad');
    writeFileSync(logPath, 'x\n');

    const badCursor = await harness.app.request('/api/tasks/t_bad/log?cursor=!!!!', {
      headers: bearer,
    });
    expect(badCursor.status).toBe(400);
    const cursorEnvelope = await readEnvelope(badCursor);
    expect(cursorEnvelope.error?.code).toBe('parameter_invalid');

    const badTail = await harness.app.request('/api/tasks/t_bad/log?tail=0', { headers: bearer });
    expect(badTail.status).toBe(400);

    const notNumber = await harness.app.request('/api/tasks/t_bad/log?tail=abc', {
      headers: bearer,
    });
    expect(notNumber.status).toBe(400);
  });

  test('requires the Bearer token', async () => {
    const harness = makeHarness();
    insertTask(harness, 't_auth');
    const response = await harness.app.request('/api/tasks/t_auth/log');
    expect(response.status).toBe(401);
  });
});
