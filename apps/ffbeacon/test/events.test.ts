import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type openDatabase, withWriteTx } from '../src/server/db';
import { getTaskById, insertTrialTask, toTaskSummary } from '../src/server/repo/tasks';
import { createEventBus, type EventBus } from '../src/server/sse';
import { bearer, cleanupAll, makeHarness, readEnvelope } from './support';

afterEach(cleanupAll);

async function sessionCookie(app: ReturnType<typeof makeHarness>['app']): Promise<string> {
  const response = await app.request('/');
  const header = response.headers.get('set-cookie') ?? '';
  const cookie = header.split(';')[0] ?? '';
  expect(cookie).toContain('ffbeacon_session=');
  return cookie;
}

function insertQueued(db: ReturnType<typeof openDatabase>, root: string, id: string): void {
  mkdirSync(join(root, 'tmp', 'trials'), { recursive: true });
  withWriteTx(db, (seq) => {
    insertTrialTask(db, seq, {
      id,
      group_id: 'g_sse',
      media_id: 'm_sse',
      preset_id: null,
      preset_name: null,
      source_path_snapshot: join(root, 'source.mp4'),
      output_path: join(root, 'tmp', 'trials', `${id}.mp4`),
      params_json: '{}',
      params_hash: 'a'.repeat(64),
      params_contract: 1,
      compile_meta_json: '{}',
      argv_json: '[]',
      warnings_json: '[]',
      log_path: join(root, 'logs', `${id}.log`),
      created_by: 'cli',
      created_at: '2026-11-19T00:00:00.000Z',
    });
  });
}

async function readOnce(
  app: ReturnType<typeof makeHarness>['app'],
  url: string,
  cookie: string,
  signal: AbortSignal,
): Promise<string> {
  const response = await app.request(url, { headers: { Cookie: cookie }, signal });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('no stream body');
  }
  const decoder = new TextDecoder();
  let text = '';
  // The stream opens with a comment frame so `onopen` does not wait for a ping.
  while (!text.includes('event: ')) {
    const { value, done } = await reader.read();
    if (done || !value) {
      break;
    }
    text += decoder.decode(value);
  }
  return text;
}

describe('GET /api/events', () => {
  test('an old cursor yields one snapshot with the current list', async () => {
    const events = createEventBus();
    const harness = makeHarness({ events });
    for (let index = 0; index < 4; index += 1) {
      withWriteTx(harness.ctx.db, () => undefined);
    }
    insertQueued(harness.ctx.db, harness.root, 't_a');
    insertQueued(harness.ctx.db, harness.root, 't_b');
    const cookie = await sessionCookie(harness.app);

    const controller = new AbortController();
    const text = await readOnce(harness.app, '/api/events?since=0', cookie, controller.signal);
    controller.abort();
    events.close();

    expect(text).toContain('event: snapshot');
    const dataLine = text.split('\n').find((line) => line.startsWith('data: ')) ?? '';
    const data = JSON.parse(dataLine.slice('data: '.length)) as {
      tasks: Array<{ id: string }>;
      next_seq: number;
    };
    expect(data.tasks.map((task) => task.id)).toEqual(['t_a', 't_b']);
    expect(data.next_seq).toBeGreaterThanOrEqual(6);
  });

  test('a covered cursor replays each task as its own event', async () => {
    const events = createEventBus();
    const harness = makeHarness({ events });
    insertQueued(harness.ctx.db, harness.root, 't_a');
    insertQueued(harness.ctx.db, harness.root, 't_b');
    const cookie = await sessionCookie(harness.app);

    const controller = new AbortController();
    const response = await harness.app.request('/api/events?since=0', {
      headers: { Cookie: cookie },
      signal: controller.signal,
    });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('id: 2')) {
      const { value, done } = (await reader?.read()) ?? { value: undefined, done: true };
      if (done || !value) {
        break;
      }
      text += decoder.decode(value);
    }
    controller.abort();
    events.close();

    expect(text).toContain('event: task');
    expect(text).toContain('id: 1');
    expect(text).toContain('id: 2');
    expect(text).not.toContain('event: snapshot');
  });

  test('a live publish reaches an open stream', async () => {
    const events = createEventBus();
    const harness = makeHarness({ events });
    insertQueued(harness.ctx.db, harness.root, 't_live');
    const cookie = await sessionCookie(harness.app);
    const row = getTaskById(harness.ctx.db, 't_live');
    if (!row) {
      throw new Error('missing task row');
    }

    const controller = new AbortController();
    const response = await harness.app.request('/api/events', {
      headers: { Cookie: cookie },
      signal: controller.signal,
    });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    const readUntil = async (marker: string): Promise<string> => {
      let text = '';
      while (!text.includes(marker)) {
        const { value, done } = (await reader?.read()) ?? { value: undefined, done: true };
        if (done || !value) {
          break;
        }
        text += decoder.decode(value);
      }
      return text;
    };
    events.publish(toTaskSummary(row));
    const first = await readUntil('event: task');
    // No since was sent, so the first event frame is the live publish.
    expect(first).toContain('event: task');
    expect(first).toContain(`id: ${row.seq}`);

    events.publish({ ...toTaskSummary(row), seq: row.seq + 1, id: 't_live_2' });
    const second = await readUntil(`id: ${row.seq + 1}`);
    expect(second).toContain(`id: ${row.seq + 1}`);
    controller.abort();
    events.close();
  });

  test('a cursor past the stored max seq gets a snapshot instead of silence', async () => {
    const events = createEventBus();
    const harness = makeHarness({ events });
    insertQueued(harness.ctx.db, harness.root, 't_a');
    const cookie = await sessionCookie(harness.app);

    // The client believes it is at seq 9999 (restored or rolled-back database).
    const controller = new AbortController();
    const text = await readOnce(harness.app, '/api/events?since=9999', cookie, controller.signal);
    controller.abort();
    events.close();

    expect(text).toContain('event: snapshot');
    const dataLine = text.split('\n').find((line) => line.startsWith('data: ')) ?? '';
    const data = JSON.parse(dataLine.slice('data: '.length)) as {
      tasks: Array<{ id: string }>;
      next_seq: number;
    };
    expect(data.tasks.map((task) => task.id)).toEqual(['t_a']);
    // next_seq is the value the client must send as `since` next time.
    expect(data.next_seq).toBe(1);
  });

  test('a client cancel releases the bus listener and the close hook', async () => {
    const inner = createEventBus();
    let listeners = 0;
    const bus: EventBus = {
      publish: (task) => inner.publish(task),
      subscribe(listener) {
        const off = inner.subscribe(listener);
        listeners += 1;
        return () => {
          listeners -= 1;
          off();
        };
      },
      onClose: (listener) => inner.onClose(listener),
      close: () => inner.close(),
      get closed() {
        return inner.closed;
      },
    };
    const harness = makeHarness({ events: bus });
    const cookie = await sessionCookie(harness.app);

    const response = await harness.app.request('/api/events', { headers: { Cookie: cookie } });
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('no stream body');
    }
    expect(listeners).toBe(1);

    await reader.cancel();
    expect(listeners).toBe(0);
    inner.close();
  });

  test('requires the UI session cookie instead of a Bearer token', async () => {
    const harness = makeHarness();
    const none = await harness.app.request('/api/events');
    expect(none.status).toBe(401);
    const bearerOnly = await harness.app.request('/api/events', { headers: bearer });
    expect(bearerOnly.status).toBe(401);

    const badSince = await harness.app.request('/api/events?since=abc', {
      headers: { Cookie: await sessionCookie(harness.app) },
    });
    const envelope = await readEnvelope(badSince);
    expect(envelope.error?.code).toBe('parameter_invalid');
  });
});
