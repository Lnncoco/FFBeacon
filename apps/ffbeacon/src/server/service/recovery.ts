import type { Database } from 'bun:sqlite';
import { makeError } from '@ffbeacon/contract';
import { listRunningTasks, recoverTaskInterrupted } from '../repo/tasks';
import type { EventBus } from '../sse';
import { publishTask } from './publish';

export interface RecoveryRuntime {
  events?: EventBus;
  now?: () => number;
}

/**
 * Boot recovery (interface.md §4.3): a `running` row cannot survive a restart
 * because the process that owned it is gone. Each one becomes `failed` with
 * `interrupted`; the retention sweep that follows deletes the partial output.
 */
export function recoverInterruptedTasks(db: Database, runtime: RecoveryRuntime = {}): number {
  const now = runtime.now ?? Date.now;
  let recovered = 0;
  for (const row of listRunningTasks(db)) {
    const updated = recoverTaskInterrupted(db, row.id, {
      error: makeError(
        'interrupted',
        'The server stopped while this trial was running.',
        'Create the trial again; the partial output was removed.',
        { reason: 'server_restart' },
      ),
      nowIso: new Date(now()).toISOString(),
    });
    if (updated) {
      recovered += 1;
      publishTask(runtime.events, updated);
    }
  }
  return recovered;
}
