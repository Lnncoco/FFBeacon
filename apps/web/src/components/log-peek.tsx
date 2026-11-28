import type { TaskSummary } from '@ffbeacon/contract';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { fetchTaskLog, toApiError } from '../lib/api';
import { filterKeyLines } from '../lib/taskLog';
import { isFinishingPhase } from '../lib/taskPhase';

interface LogPeekProps {
  task: TaskSummary | null;
  onOpen: (id: string) => void;
}

/**
 * The queue page's one-line-per-event echo of the busiest task. It shares the
 * detail page's key-line filter, so "关键" means the same thing everywhere; the
 * full output stays one click away.
 */
export function LogPeek({ task, onOpen }: LogPeekProps) {
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const taskId = task?.id ?? null;
  const live = task?.status === 'running';

  useEffect(() => {
    if (taskId === null) {
      setLines([]);
      setLoaded(true);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLines([]);
    setError(null);
    setLoaded(false);

    const tick = async (): Promise<void> => {
      try {
        const log = await fetchTaskLog(taskId, { tail: 240 });
        if (stopped) {
          return;
        }
        setLines(log.lines);
        setError(null);
        setLoaded(true);
        if (live) {
          timer = setTimeout(tick, 2500);
        }
      } catch (cause) {
        if (!stopped) {
          setError(toApiError(cause).message);
          setLoaded(true);
          if (live) {
            timer = setTimeout(tick, 5000);
          }
        }
      }
    };

    void tick();
    return () => {
      stopped = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    };
  }, [taskId, live]);

  if (task === null) {
    return null;
  }

  const key = filterKeyLines(lines);
  const visible = key.slice(-6);
  // Repeat lines are normal in ffmpeg output; occurrence number keeps the key
  // stable as the tail slides forward.
  const seen = new Map<string, number>();
  const shown = visible.map((text) => {
    const occurrence = (seen.get(text) ?? 0) + 1;
    seen.set(text, occurrence);
    return { id: `${occurrence}:${text}`, text };
  });
  const label =
    task.status === 'running'
      ? isFinishingPhase(task.phase)
        ? '收尾中'
        : '运行中'
      : task.status === 'done'
        ? '已完成'
        : task.status === 'failed'
          ? '失败'
          : task.status === 'draft'
            ? '待确认'
            : task.status === 'queued'
              ? '排队中'
              : task.status === 'rejected'
                ? '已驳回'
                : '已停止';

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <header className="flex flex-wrap items-center gap-2.5 border-b px-4 py-2.5">
        <h2 className="text-body font-semibold tracking-tight">输出</h2>
        <span className="min-w-0 flex-1 truncate text-meta text-muted-foreground">
          {task.source_name ?? task.id} · {label}
          {key.length > visible.length ? ` · 最近 ${visible.length} 条关键输出` : ''}
        </span>
        <Button variant="ghost" size="xs" onClick={() => onOpen(task.id)}>
          打开详情
        </Button>
      </header>
      <div className="max-h-40 overflow-hidden bg-[var(--console-bg)] px-4 py-2">
        {error !== null ? (
          <p className="py-1 font-mono text-meta text-destructive">{error}</p>
        ) : !loaded ? (
          <div role="status" className="space-y-2 py-1.5" aria-busy="true" aria-label="输出载入中">
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ) : visible.length === 0 ? (
          <p className="py-1 font-mono text-meta text-muted-foreground">
            {task.status === 'running' ? '等待输出…' : '（暂无关键输出）'}
          </p>
        ) : (
          shown.map((line) => (
            <p
              key={line.id}
              className={`truncate font-mono text-meta leading-[20px] ${lineTone(line.text)}`}
              title={line.text}
            >
              {line.text}
            </p>
          ))
        )}
      </div>
    </section>
  );
}

function lineTone(line: string): string {
  if (/error|failed|invalid|no such|unable to|could not|nothing was written/i.test(line)) {
    return 'text-destructive';
  }
  if (/warning|deprecated|discard/i.test(line)) {
    return 'text-warning';
  }
  if (/^(video|audio|subtitle):|progress=end|muxing overhead/i.test(line.trim())) {
    return 'text-muted-foreground';
  }
  return 'text-foreground';
}
