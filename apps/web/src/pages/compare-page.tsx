import type { TaskDetail } from '@ffbeacon/contract';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CompareDialog } from '../components/compare-dialog';
import { type ApiError, fetchTask, toApiError } from '../lib/api';

/**
 * Compare is its own surface with its own address, but it is always about one
 * task: the group and source name come from that task's detail.
 */
export function ComparePage({
  taskId,
  onBack,
  onOpen,
  onMutated,
}: {
  taskId: string;
  onBack: () => void;
  onOpen: (id: string) => void;
  onMutated: () => void;
}) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    let stopped = false;
    setDetail(null);
    setError(null);
    void fetchTask(taskId)
      .then((next) => {
        if (!stopped) {
          setDetail(next);
        }
      })
      .catch((cause: unknown) => {
        if (!stopped) {
          setError(toApiError(cause));
        }
      });
    return () => {
      stopped = true;
    };
  }, [taskId]);

  if (error !== null) {
    return (
      <div className="rounded-xl border bg-card page-in p-6">
        <p className="text-body-sm font-medium text-destructive">无法读取任务：{error.message}</p>
        <p className="mt-1 text-meta text-muted-foreground">{error.hint}</p>
        <Button variant="outline" size="sm" className="mt-4" onClick={onBack}>
          返回任务
        </Button>
      </div>
    );
  }

  if (detail === null) {
    return (
      <div className="grid min-h-[40vh] place-items-center text-body-sm text-muted-foreground">
        正在读取同组试编码…
      </div>
    );
  }

  if (detail.summary.group_id === null) {
    return (
      <div className="rounded-xl border bg-card page-in p-6">
        <p className="text-body-sm font-medium">这个任务不属于试编码组，没有可对照的同组 trial。</p>
        <p className="mt-1 text-meta text-muted-foreground">
          从试编码生成的同组任务才能并排比较体积与画质。
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={onBack}>
          返回任务
        </Button>
      </div>
    );
  }

  return (
    <CompareDialog
      groupId={detail.summary.group_id}
      currentTaskId={taskId}
      sourceName={detail.summary.source_name}
      onClose={onBack}
      onOpen={onOpen}
      onMutated={onMutated}
    />
  );
}
