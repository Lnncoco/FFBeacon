import type { TaskSummary } from '@ffbeacon/contract';
import { useState } from 'react';
import { toast } from 'sonner';
import { pinTask, toApiError } from '../lib/api';

/**
 * Manual pin toggle (spec §6.5): a pinned artifact survives retention sweeps.
 * The caller supplies the refresh so this hook does not own the watch state.
 */
export function useTaskPin(
  taskId: string,
  summary: TaskSummary | null,
  reloadDetail: () => Promise<void>,
  onMutated: () => void,
): { pinBusy: boolean; togglePin: () => Promise<void> } {
  const [pinBusy, setPinBusy] = useState(false);

  const togglePin = async (): Promise<void> => {
    if (summary === null || pinBusy) {
      return;
    }
    setPinBusy(true);
    try {
      await pinTask(taskId, !summary.pinned);
      await reloadDetail();
      onMutated();
      toast.success(summary.pinned ? '已取消固定' : '已固定产物，清理时保留');
    } catch (cause) {
      const failure = toApiError(cause);
      toast.error(`${failure.message} ${failure.hint}`);
    } finally {
      setPinBusy(false);
    }
  };

  return { pinBusy, togglePin };
}
