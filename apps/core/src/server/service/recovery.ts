import type { Database } from 'bun:sqlite';
import { makeError } from '@ffbeacon/contract';
import { removePartialOutput } from '../../infra/paths';
import { killProcessTree } from '../../infra/process';
import { appendTaskWarning, listRunningTasks, recoverTaskInterrupted } from '../repo/tasks';
import type { EventBus } from '../sse';
import { publishTask } from './task-events';

export interface RecoveryRuntime {
  events?: EventBus;
  now?: () => number;
}

/**
 * Boot recovery: a `running` row cannot survive a restart because the process
 * that owned it is gone. Mark it failed first (CAS), then reap the recorded
 * child pid; a restart never silently retries work.
 */
export async function recoverInterruptedTasks(
  db: Database,
  runtime: RecoveryRuntime = {},
): Promise<number> {
  const now = runtime.now ?? Date.now;
  let recovered = 0;
  for (const row of listRunningTasks(db)) {
    const updated = recoverTaskInterrupted(db, row.id, {
      error: makeError(
        'interrupted',
        `The server stopped while this ${row.kind === 'render' ? 'render' : 'trial'} was running.`,
        'Create the task again after the server is back; restart does not retry automatically.',
        { reason: 'server_restart' },
      ),
      nowIso: new Date(now()).toISOString(),
    });
    if (!updated) {
      continue;
    }
    recovered += 1;
    publishTask(runtime.events, updated);
    const childPid = childPidOf(updated.run_meta_json);
    if (childPid !== null) {
      const alive = await killProcessTree(childPid);
      if (alive) {
        appendTaskWarning(db, updated.id, {
          code: 'orphan_process_alive',
          message: `The encoder process ${childPid} was still alive after the boot kill; end it manually.`,
        });
      }
    }
    removePartialOutput(updated.output_path, updated.id);
  }
  return recovered;
}

function childPidOf(runMetaJson: string | null): number | null {
  if (!runMetaJson) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(runMetaJson);
    if (typeof value !== 'object' || value === null) {
      return null;
    }
    const pid = (value as { child_pid?: unknown }).child_pid;
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}
