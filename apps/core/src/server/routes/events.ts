import {
  MAX_TASK_LIMIT,
  type SnapshotEventData,
  type TaskEventData,
  type TaskSummary,
} from '@ffbeacon/contract';
import type { Context } from 'hono';
import { AppError } from '../../infra/errors';
import type { ServerContext } from '../app';
import { readMeta } from '../db';
import { getOldestTaskSeq, listRecentTasks, listTasks, toTaskSummary } from '../repo/tasks';
import type { EventBus } from '../sse';

/** interface.md §8: at most this many rows are replayed one event at a time. */
const MAX_REPLAY_ROWS = 5000;
const PING_INTERVAL_MS = 15_000;

/**
 * `GET /api/events` — one SSE stream per UI tab, session cookie only.
 *
 * A client that reconnects sends `Last-Event-ID` (or `?since=<seq>`). When the
 * gap is fully covered by stored rows, each task is replayed as its own
 * `event: task`; when rows were pruned, the client is further behind than the
 * oldest stored seq, or its cursor is past the stored max seq (a restored or
 * rolled-back database), one `event: snapshot` carries the current list and
 * `next_seq`. The subscription is registered before the replay so nothing
 * committed in between is lost; live events already folded into the replay are
 * dropped by seq.
 */
export function eventsRoute(c: Context, ctx: ServerContext, events: EventBus): Response {
  const since = parseSince(c);
  let closeStream: (() => void) | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      let buffering = true;
      let lastSeq = since ?? -1;
      const buffered: TaskSummary[] = [];

      const send = (text: string): void => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          close();
        }
      };

      const frame = (event: string, id: number | null, data: unknown): string =>
        `${id === null ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

      const unsubscribe = events.subscribe((task) => {
        if (buffering) {
          buffered.push(task);
          return;
        }
        send(frame('task', task.seq, { seq: task.seq, task } satisfies TaskEventData));
      });

      const unregister = events.onClose(() => close());

      function close(): void {
        if (closed) {
          return;
        }
        closed = true;
        clearInterval(ping);
        unsubscribe();
        unregister();
        try {
          c.req.raw.signal.removeEventListener('abort', close);
        } catch {
          // Older runtimes may not expose removeEventListener on the signal.
        }
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      }

      const ping = setInterval(() => send('event: ping\ndata: {}\n\n'), PING_INTERVAL_MS);
      c.req.raw.signal.addEventListener('abort', close);
      closeStream = close;

      // An empty replay would leave the response without body bytes, so the
      // browser's `onopen` would wait for the first ping. A comment frame
      // flushes the headers and is ignored by EventSource.
      send(': open\n\n');

      /**
       * The snapshot carries the current list plus `next_seq`; the client sends
       * that value as `since` on the next connect (interface.md §8).
       */
      const sendSnapshot = (): void => {
        const tasks = listRecentTasks(ctx.db, MAX_REPLAY_ROWS).map((row) => toTaskSummary(row));
        const next_seq =
          tasks.length > 0 ? (tasks[tasks.length - 1] as TaskSummary).seq : readMeta(ctx.db).seq;
        send(frame('snapshot', null, { tasks, next_seq } satisfies SnapshotEventData));
        lastSeq = next_seq;
      };

      if (since !== null) {
        // A cursor past the stored max seq means the database was restored or
        // rolled back under the client. Replay would be empty forever, so send
        // the current state and restart from its `next_seq`.
        const ahead = since > readMeta(ctx.db).seq;
        const oldest = getOldestTaskSeq(ctx.db);
        const replay =
          ahead || (oldest !== null && since < oldest - 1) ? null : collectRows(ctx.db, since);
        if (replay === null || replay.truncated) {
          sendSnapshot();
        } else {
          for (const row of replay.rows) {
            const task = toTaskSummary(row);
            send(frame('task', task.seq, { seq: task.seq, task } satisfies TaskEventData));
            lastSeq = Math.max(lastSeq, task.seq);
          }
        }
      }

      buffering = false;
      for (const task of buffered.sort((left, right) => left.seq - right.seq)) {
        if (task.seq <= lastSeq) {
          continue;
        }
        lastSeq = task.seq;
        send(frame('task', task.seq, { seq: task.seq, task } satisfies TaskEventData));
      }
    },
    // A clean client cancel must release the bus listener and the ping timer,
    // exactly like an abort or a server shutdown does.
    cancel() {
      closeStream?.();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function collectRows(
  db: ServerContext['db'],
  since: number,
): { rows: ReturnType<typeof listTasks>['rows']; truncated: boolean } {
  const rows: ReturnType<typeof listTasks>['rows'] = [];
  let cursor = since;
  let truncated = false;
  for (;;) {
    const page = listTasks(db, { since: cursor, limit: MAX_TASK_LIMIT });
    rows.push(...page.rows);
    if (!page.hasMore) {
      break;
    }
    if (rows.length >= MAX_REPLAY_ROWS) {
      truncated = true;
      break;
    }
    const last = page.rows.at(-1);
    if (!last) {
      break;
    }
    cursor = last.seq;
  }
  return { rows: rows.slice(0, MAX_REPLAY_ROWS), truncated };
}

function parseSince(c: Context): number | null {
  const raw = c.req.header('last-event-id') ?? c.req.query('since');
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new AppError(
      'parameter_invalid',
      'The replay position is not valid.',
      'Send Last-Event-ID as the seq from the previous event, or omit it.',
      { fields: [{ field: 'since', reason: 'not_a_non_negative_integer' }] },
    );
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    throw new AppError(
      'parameter_invalid',
      'The replay position is out of range.',
      'Send Last-Event-ID as the seq from the previous event, or omit it.',
      { fields: [{ field: 'since', reason: 'out_of_range' }] },
    );
  }
  return value;
}
