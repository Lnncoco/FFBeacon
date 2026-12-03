import type { TaskSummary } from '@ffbeacon/contract';
import { useEffect, useState } from 'react';
import { listTasksByGroup } from '../lib/api';

/**
 * One snapshot of the task's group, ordered by creation. The list endpoint is
 * ordered by seq, which moves whenever a row updates; a comparison that
 * reorders on refresh would be unreadable, so this sorts once per load.
 */
/** Creation order, stable across refreshes (the API orders by seq). */
export function orderGroupTasks(tasks: readonly TaskSummary[]): TaskSummary[] {
  return [...tasks].sort(
    (left, right) =>
      left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id),
  );
}

export function useTaskGroup(groupId: string | null): TaskSummary[] {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);

  useEffect(() => {
    setTasks([]);
    if (groupId === null) {
      return;
    }
    let stopped = false;
    void listTasksByGroup(groupId)
      .then((page) => {
        if (!stopped) {
          setTasks(orderGroupTasks(page.tasks));
        }
      })
      .catch(() => {
        // Comparison is best-effort; the rest of the dialog still works.
      });
    return () => {
      stopped = true;
    };
  }, [groupId]);

  return tasks;
}
