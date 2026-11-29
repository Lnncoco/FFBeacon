import type { TaskSummary, WaitData } from '@ffbeacon/contract';

export interface WaitRuntime {
  fetchTask: (id: string) => Promise<TaskSummary>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface WaitOptions {
  timeoutMs: number;
  intervalMs: number;
}

/**
 * Polls task details until every task is terminal, one becomes a draft, or the
 * deadline passes. A draft is never treated as a timeout: a human review is the
 * expected next action (interface.md §5.3), so the caller exits 0 with
 * `pending_review: true`.
 */
export async function waitForTasks(
  ids: string[],
  options: WaitOptions,
  runtime: WaitRuntime,
): Promise<WaitData> {
  const now = runtime.now ?? Date.now;
  const sleep =
    runtime.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const started = now();

  for (;;) {
    const tasks = await Promise.all(ids.map((id) => runtime.fetchTask(id)));
    const waited = now() - started;
    if (tasks.some((task) => task.status === 'draft')) {
      return { pending_review: true, timed_out: false, waited_ms: waited, tasks };
    }
    if (tasks.every((task) => task.terminal)) {
      return { pending_review: false, timed_out: false, waited_ms: waited, tasks };
    }
    const remaining = options.timeoutMs - waited;
    if (remaining <= 0) {
      return { pending_review: false, timed_out: true, waited_ms: waited, tasks };
    }
    await sleep(Math.max(0, Math.min(options.intervalMs, remaining)));
  }
}
