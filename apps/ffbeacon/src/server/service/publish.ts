import { type TaskRow, toTaskSummary } from '../repo/tasks';
import type { EventBus } from '../sse';

/**
 * Publishes only committed rows. Callers invoke this after `withWriteTx` (or a
 * repo CAS helper) returned, never from inside the transaction.
 */
export function publishTask(events: EventBus | undefined, row: TaskRow | null): void {
  if (!events || !row) {
    return;
  }
  events.publish(toTaskSummary(row));
}
