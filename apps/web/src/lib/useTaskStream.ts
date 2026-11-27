import {
  API_EVENTS_PATH,
  DEFAULT_TASK_LIMIT,
  MAX_TASK_LIMIT,
  type SnapshotEventData,
  snapshotEventDataSchema,
  type TaskEventData,
  type TaskListData,
  type TaskSummary,
  taskEventDataSchema,
} from '@ffbeacon/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { listTasks } from './api';

export interface TaskStream {
  tasks: TaskSummary[];
  /** `live` = SSE connected; `polling` = REST fallback; `connecting` = first load. */
  status: 'connecting' | 'live' | 'polling';
  /** Replaces the list with one REST read; used after a mutation. */
  refresh: () => void;
  /** Older rows exist beyond the loaded window. */
  hasMore: boolean;
  /** A wider page is being fetched. */
  loadingMore: boolean;
  /** The loaded window reached MAX_TASK_LIMIT while older rows still exist. */
  atLimit: boolean;
  /** Fetches the next wider page (200 rows at a time, capped at 1000). */
  loadMore: () => void;
}

const POLL_INTERVAL_MS = 3000;
const RECONNECT_INTERVAL_MS = 10_000;

/**
 * Queue state comes from `GET /api/events` (interface.md §8). The first paint
 * is one REST page so the list is complete; the stream then opens from
 * `next_seq`, so nothing committed in between is lost. When the stream cannot
 * connect (dev server without the session cookie), a REST poll keeps the page
 * usable and the stream is retried in the background.
 *
 * Without `?since` the page is the NEWEST `limit` rows (older-first inside the
 * page), so a REST answer can be older than rows the stream already delivered;
 * such an answer is merged instead of replacing the list. `loadMore` only
 * widens the same newest-first window, so every loaded row stays in it.
 */
export function useTaskStream(): TaskStream {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [status, setStatus] = useState<TaskStream['status']>('connecting');
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const byId = useRef(new Map<string, TaskSummary>());
  const lastSeq = useRef(0);
  const mounted = useRef(true);
  const refreshGen = useRef(0);
  const limitRef = useRef(DEFAULT_TASK_LIMIT);
  const loadingMoreRef = useRef(false);

  const apply = useCallback((rows: TaskSummary[], replace: boolean): void => {
    const map = byId.current;
    if (replace) {
      map.clear();
    }
    for (const row of rows) {
      map.set(row.id, row);
      lastSeq.current = Math.max(lastSeq.current, row.seq);
    }
    setTasks(sortRows([...map.values()]));
  }, []);

  /**
   * A page replaces the list only when it was fetched with the current window
   * and reaches the newest seq already seen. An older or narrower answer (a
   * poll that started before a task event, a refresh racing `loadMore`) only
   * adds rows we did not have.
   */
  const applyPage = useCallback(
    (page: TaskListData, limit: number): void => {
      const current = limit >= limitRef.current;
      if (current) {
        setHasMore(page.has_more);
      }
      const pageMax = page.tasks.reduce((max, row) => Math.max(max, row.seq), 0);
      if (current && pageMax >= lastSeq.current) {
        apply(page.tasks, true);
        return;
      }
      const map = byId.current;
      let added = false;
      for (const row of page.tasks) {
        if (!map.has(row.id)) {
          map.set(row.id, row);
          lastSeq.current = Math.max(lastSeq.current, row.seq);
          added = true;
        }
      }
      if (added) {
        setTasks(sortRows([...map.values()]));
      }
    },
    [apply],
  );

  const refresh = useCallback(() => {
    const generation = ++refreshGen.current;
    const limit = limitRef.current;
    void listTasks(limit)
      .then((page) => {
        if (mounted.current && generation === refreshGen.current) {
          applyPage(page, limit);
        }
      })
      .catch(() => {
        // The stream or the next poll retries; a failed refresh is not state.
      });
  }, [applyPage]);

  const loadMore = useCallback(() => {
    const limit = limitRef.current;
    if (loadingMoreRef.current || limit >= MAX_TASK_LIMIT) {
      return;
    }
    const next = Math.min(MAX_TASK_LIMIT, limit + DEFAULT_TASK_LIMIT);
    loadingMoreRef.current = true;
    setLoadingMore(true);
    void listTasks(next)
      .then((page) => {
        if (!mounted.current) {
          return;
        }
        limitRef.current = next;
        applyPage(page, next);
      })
      .catch(() => {
        // The window stays as it was; the button can be retried.
      })
      .finally(() => {
        loadingMoreRef.current = false;
        if (mounted.current) {
          setLoadingMore(false);
        }
      });
  }, [applyPage]);

  useEffect(() => {
    mounted.current = true;
    let source: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;

    const stopPolling = (): void => {
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const poll = (): void => {
      const limit = limitRef.current;
      void listTasks(limit)
        .then((page) => {
          if (!stopped) {
            applyPage(page, limit);
          }
        })
        .catch(() => {});
    };

    const startPolling = (): void => {
      if (stopped || pollTimer !== null) {
        return;
      }
      setStatus('polling');
      poll();
      pollTimer = setInterval(poll, POLL_INTERVAL_MS);
    };

    const scheduleReconnect = (): void => {
      if (stopped || reconnectTimer !== null) {
        return;
      }
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, RECONNECT_INTERVAL_MS);
    };

    const connect = (): void => {
      if (stopped || source !== null) {
        return;
      }
      // `next_seq` from the snapshot / last applied row is the next `--since`.
      const url = `${API_EVENTS_PATH}?since=${lastSeq.current}`;
      const current = new EventSource(url, { withCredentials: true });
      source = current;

      current.addEventListener('task', (event) => {
        if (stopped || source !== current) {
          return;
        }
        const parsed = taskEventDataSchema.safeParse(parseJson((event as MessageEvent).data));
        if (parsed.success) {
          apply([(parsed.data as TaskEventData).task], false);
        }
      });

      current.addEventListener('snapshot', (event) => {
        if (stopped || source !== current) {
          return;
        }
        const parsed = snapshotEventDataSchema.safeParse(parseJson((event as MessageEvent).data));
        if (parsed.success) {
          const snapshot = parsed.data as SnapshotEventData;
          lastSeq.current = Math.max(lastSeq.current, snapshot.next_seq);
          apply(snapshot.tasks, true);
        }
      });

      current.onopen = () => {
        if (stopped || source !== current) {
          return;
        }
        setStatus('live');
        stopPolling();
      };

      current.onerror = () => {
        // A superseded connection must not close the live one or start a second
        // reconnect; only the connection this handler was bound to is ours.
        if (stopped || source !== current) {
          return;
        }
        current.close();
        source = null;
        startPolling();
        scheduleReconnect();
      };
    };

    // Dev only: Vite serves the HTML, so the server's session cookie has to be
    // fetched from the dev middleware before the first authenticated request.
    const session: Promise<unknown> = import.meta.env.DEV
      ? fetch('/__dev/session', { credentials: 'same-origin' }).catch(() => undefined)
      : Promise.resolve();

    void session
      .then(() => listTasks(limitRef.current))
      .then((page) => {
        if (stopped) {
          return;
        }
        applyPage(page, limitRef.current);
        // `next_seq` of the page is where the SSE replay starts; rows are
        // applied first so a task committed meanwhile is not replayed twice.
        lastSeq.current = Math.max(lastSeq.current, page.next_seq);
        connect();
      })
      .catch(() => {
        if (!stopped) {
          startPolling();
          connect();
        }
      });

    return () => {
      stopped = true;
      mounted.current = false;
      refreshGen.current += 1;
      stopPolling();
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      source?.close();
      source = null;
    };
  }, [apply, applyPage]);

  return {
    tasks,
    status,
    refresh,
    hasMore,
    loadingMore,
    atLimit: hasMore && limitRef.current >= MAX_TASK_LIMIT,
    loadMore,
  };
}

function sortRows(rows: TaskSummary[]): TaskSummary[] {
  return rows.sort((left, right) => right.seq - left.seq);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
