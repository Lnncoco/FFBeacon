import type { TaskDetail } from '@ffbeacon/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiError, fetchTask, fetchTaskLog, toApiError } from '../lib/api';

const LOG_LIMIT_LINES = 2000;

/**
 * Live view of one task: detail plus appended log, polled until both settle.
 * Poll failures stay in this hook's `error`; mutations refresh through
 * `refreshDetail` and keep their own error channel.
 */
export function useTaskWatch(taskId: string): {
  detail: TaskDetail | null;
  lines: string[];
  error: ApiError | null;
  refreshDetail: () => Promise<TaskDetail>;
} {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const cursorRef = useRef<string | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    cursorRef.current = null;
    setLines([]);
    setDetail(null);
    setError(null);

    const tick = async (): Promise<void> => {
      try {
        const next = await fetchTask(taskId);
        const log = await fetchTaskLog(
          taskId,
          cursorRef.current === null ? { tail: 200 } : { cursor: cursorRef.current },
        );
        if (stopped) {
          return;
        }
        cursorRef.current = log.cursor;
        setDetail(next);
        setError(null);
        if (log.lines.length > 0) {
          setLines((previous) => [...previous, ...log.lines].slice(-LOG_LIMIT_LINES));
        }
        if (!next.summary.terminal || !log.eof) {
          timer = setTimeout(tick, next.summary.status === 'running' ? 1000 : 2500);
        }
      } catch (cause) {
        if (!stopped) {
          const failure = toApiError(cause);
          setError(failure);
          // A missing task will never come back; stop polling instead of
          // spinning on a permanent 404.
          if (failure.code !== 'task_not_found') {
            timer = setTimeout(tick, 3000);
          }
        }
      }
    };

    void tick();
    return () => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [taskId]);

  /** One-shot refresh after a mutation; the polling loop keeps its cursor. */
  const refreshDetail = useCallback(async (): Promise<TaskDetail> => {
    const next = await fetchTask(taskId);
    setDetail(next);
    setError(null);
    return next;
  }, [taskId]);

  return { detail, lines, error, refreshDetail };
}
