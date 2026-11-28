import type { Database } from 'bun:sqlite';
import { MAX_TASK_ATTEMPTS, makeError, type Warning, warningSchema } from '@ffbeacon/contract';
import {
  listRunningTasks,
  recoverTaskInterrupted,
  requeueInterruptedTask,
  type TaskRow,
} from '../repo/tasks';
import type { EventBus } from '../sse';
import { publishTask } from './task-events';

const MAX_STORED_WARNINGS = 20;

export interface RecoveryRuntime {
  events?: EventBus;
  now?: () => number;
}

/**
 * Boot recovery (interface.md §4.3): a `running` row cannot survive a restart
 * because the process that owned it is gone. An unattended run must not lose
 * hours of work to a restart, so the row is requeued with `attempt + 1` while
 * attempts remain; only the last attempt becomes `failed` / `interrupted`.
 * The retention sweep that follows removes the partial trial output.
 */
export function recoverInterruptedTasks(db: Database, runtime: RecoveryRuntime = {}): number {
  const now = runtime.now ?? Date.now;
  let recovered = 0;
  for (const row of listRunningTasks(db)) {
    const nowIso = new Date(now()).toISOString();
    if (row.attempt < MAX_TASK_ATTEMPTS) {
      const retried = requeueInterruptedTask(db, row.id, {
        nowIso,
        maxAttempts: MAX_TASK_ATTEMPTS,
        warningsJson: retryWarnings(row),
      });
      if (retried) {
        recovered += 1;
        publishTask(runtime.events, retried);
        continue;
      }
    }
    const updated = recoverTaskInterrupted(db, row.id, {
      error: makeError(
        'interrupted',
        `The server stopped while this ${row.kind === 'render' ? 'render' : 'trial'} was running (attempt ${row.attempt}/${MAX_TASK_ATTEMPTS}).`,
        'Automatic retries are used up; create the task again.',
        { reason: 'server_restart', attempts: row.attempt, max_attempts: MAX_TASK_ATTEMPTS },
      ),
      nowIso,
    });
    if (updated) {
      recovered += 1;
      publishTask(runtime.events, updated);
    }
  }
  return recovered;
}

/** The retry is explicit in `show.warnings`, not silent. */
function retryWarnings(row: TaskRow): string {
  const existing = parseWarnings(row.warnings_json);
  existing.push({
    code: 'retried_after_interruption',
    message: `Attempt ${row.attempt} was interrupted when the server stopped; retried automatically (attempt ${row.attempt + 1}/${MAX_TASK_ATTEMPTS}).`,
  });
  return JSON.stringify(existing.slice(-MAX_STORED_WARNINGS));
}

function parseWarnings(text: string | null): Warning[] {
  if (!text) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value)) {
      return [];
    }
    return value.flatMap((item) => {
      const parsed = warningSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}
