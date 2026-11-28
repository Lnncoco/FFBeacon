import type { Database } from 'bun:sqlite';
import { rmSync } from 'node:fs';
import type { CancelData } from '@ffbeacon/contract';
import { AppError } from '../errors';
import { cancelTaskRow, getTaskById, type TaskRow } from '../repo/tasks';
import type { TaskRunner } from '../runner';
import type { EventBus } from '../sse';
import { publishTask } from './task-events';

export interface CancelRuntime {
  events?: EventBus;
  runner?: Pick<TaskRunner, 'requestCancel'>;
  now?: () => number;
}

const TERMINAL = new Set(['done', 'failed', 'canceled']);

/**
 * `POST /api/tasks/:id/cancel` (interface.md §4.3).
 *
 * Every id is validated before anything is canceled, so a typo in a batch
 * leaves the batch untouched. A terminal task answers `state_conflict`; a
 * queued/running row moves to `canceled` with one CAS, and the runner then kills
 * the process tree and removes the partial output.
 */
export function cancelTasks(db: Database, ids: string[], runtime: CancelRuntime = {}): CancelData {
  const now = runtime.now ?? Date.now;
  const rows: TaskRow[] = [];

  for (const id of ids) {
    const row = getTaskById(db, id);
    if (!row) {
      throw new AppError(
        'not_found',
        'The requested task does not exist.',
        'Check the id, or run `ffbeacon status` to list current tasks.',
        { reason: 'task_not_found' },
      );
    }
    if (TERMINAL.has(row.status)) {
      throw new AppError(
        'state_conflict',
        'Only draft, queued or running tasks can be canceled.',
        'Check `ffbeacon show <id>` — this task already finished or was rejected.',
        { status: row.status },
      );
    }
    rows.push(row);
  }

  const canceled: CancelData['tasks'] = [];
  for (const row of rows) {
    const updated = cancelTaskRow(db, row.id, new Date(now()).toISOString());
    if (!updated) {
      // Lost the CAS to a concurrent finish.
      throw new AppError(
        'state_conflict',
        'The task finished before it could be canceled.',
        'Check `ffbeacon show <id>` for the final state.',
        { reason: 'state_changed' },
      );
    }
    publishTask(runtime.events, updated);
    const running = runtime.runner?.requestCancel(row.id) ?? false;
    if (!running) {
      // No live process here (queued, or the runner already exited): remove a
      // stale partial file so the temp directory stays trustworthy.
      removeOutput(row.output_path);
    }
    canceled.push({ id: updated.id, status: 'canceled' });
  }

  return { tasks: canceled };
}

function removeOutput(path: string | null): void {
  if (!path) {
    return;
  }
  try {
    rmSync(path, { force: true });
  } catch {
    // A locked file is re-checked by the boot cleanup.
  }
}
