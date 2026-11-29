import type { TaskSummary } from '@ffbeacon/contract';

/**
 * In-process fan-out for `GET /api/events`. One bus per server instance; the
 * runner and every task write publish the committed `TaskSummary` after the
 * transaction has succeeded, so subscribers never see uncommitted state.
 */
export interface EventBus {
  publish(task: TaskSummary): void;
  subscribe(listener: (task: TaskSummary) => void): () => void;
  /** Registers a shutdown hook (open SSE responses close themselves). */
  onClose(listener: () => void): () => void;
  close(): void;
  readonly closed: boolean;
}

export function createEventBus(): EventBus {
  const listeners = new Set<(task: TaskSummary) => void>();
  const closeHooks = new Set<() => void>();
  let isClosed = false;

  return {
    publish(task: TaskSummary): void {
      if (isClosed) {
        return;
      }
      for (const listener of listeners) {
        try {
          listener(task);
        } catch {
          // A broken stream must not stop the other subscribers.
        }
      }
    },
    subscribe(listener: (task: TaskSummary) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onClose(listener: () => void): () => void {
      closeHooks.add(listener);
      return () => {
        closeHooks.delete(listener);
      };
    },
    close(): void {
      if (isClosed) {
        return;
      }
      isClosed = true;
      listeners.clear();
      for (const hook of closeHooks) {
        try {
          hook();
        } catch {
          // Closing is best effort.
        }
      }
      closeHooks.clear();
    },
    get closed(): boolean {
      return isClosed;
    },
  };
}
