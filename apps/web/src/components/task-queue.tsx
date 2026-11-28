import {
  MAX_TASK_ATTEMPTS,
  MAX_TASK_LIMIT,
  type TaskStatus,
  type TaskSummary,
} from '@ffbeacon/contract';
import { InboxIcon, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { isFinishingPhase } from '../lib/taskPhase';
import { formatBytes, formatDuration } from './source-panel';
import { Dot, type DotTone } from './layout';

interface TaskQueueProps {
  tasks: TaskSummary[];
  loading: boolean;
  offline: boolean;
  stale: boolean;
  hasMore: boolean;
  atLimit: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpen: (id: string) => void;
  onCompare: (id: string) => void;
  onCancel: (id: string) => void;
  onCleanup: () => void;
  cancelling: ReadonlySet<string>;
  cleaning: boolean;
}

type QueueFilter = 'all' | 'draft' | 'active' | 'problem';

const STATUS_LABEL: Record<TaskStatus, string> = {
  draft: '待确认',
  rejected: '已驳回',
  queued: '排队中',
  running: '运行中',
  done: '完成',
  failed: '失败',
  canceled: '已取消',
};

const STATUS_TONE: Record<TaskStatus, string> = {
  draft: 'text-attention',
  rejected: 'text-muted-foreground',
  queued: 'text-muted-foreground',
  running: 'text-brand',
  done: 'text-success',
  failed: 'text-destructive',
  canceled: 'text-muted-foreground',
};

const STATUS_DOT: Record<TaskStatus, DotTone> = {
  draft: 'attention',
  rejected: 'idle',
  queued: 'idle',
  running: 'live',
  done: 'ok',
  failed: 'danger',
  canceled: 'idle',
};

/**
 * One stable list. Rows keep creation order, so a running row never jumps and
 * a finished row stays where the reviewer last saw it; filters only narrow the
 * view, they never reorder it.
 */
export function TaskQueue({
  tasks,
  loading,
  offline,
  stale,
  hasMore,
  atLimit,
  loadingMore,
  onLoadMore,
  onOpen,
  onCompare,
  onCancel,
  onCleanup,
  cancelling,
  cleaning,
}: TaskQueueProps) {
  const [filter, setFilter] = useState<QueueFilter>('all');

  const counts = useMemo(
    () => ({
      all: tasks.length,
      draft: tasks.filter((task) => task.status === 'draft').length,
      active: tasks.filter((task) => task.status === 'running' || task.status === 'queued').length,
      problem: tasks.filter((task) => task.status === 'failed' || task.status === 'rejected')
        .length,
    }),
    [tasks],
  );

  const visible = useMemo(() => {
    switch (filter) {
      case 'draft':
        return tasks.filter((task) => task.status === 'draft');
      case 'active':
        return tasks.filter((task) => task.status === 'running' || task.status === 'queued');
      case 'problem':
        return tasks.filter((task) => task.status === 'failed' || task.status === 'rejected');
      default:
        return tasks;
    }
  }, [filter, tasks]);

  // Queue positions read from the FIFO order the service will follow.
  const positions = useMemo(() => {
    const queued = tasks
      .filter((task) => task.status === 'queued')
      .sort((left, right) => left.seq - right.seq);
    return new Map(queued.map((task, index) => [task.id, index + 1]));
  }, [tasks]);

  const filters = [
    ['all', '全部'],
    ['draft', '待确认'],
    ['active', '进行中'],
    ['problem', '异常'],
  ] as const;

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <header className="flex min-h-[48px] flex-wrap items-center gap-3 border-b px-4 py-2">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h2 className="text-body font-semibold tracking-tight">任务</h2>
          <span className="truncate text-meta text-muted-foreground">
            {hasMore || atLimit ? `已载入 ${tasks.length}` : `共 ${tasks.length}`}
          </span>
        </div>
        <div className="flex-1" />
        <ToggleGroup
          type="single"
          value={filter}
          onValueChange={(value) => {
            if (value !== '') {
              setFilter(value as QueueFilter);
            }
          }}
          variant="outline"
          size="sm"
          spacing={0}
          aria-label="筛选任务"
        >
          {filters.map(([value, label]) => (
            <ToggleGroupItem
              key={value}
              value={value}
              className="gap-1 px-2.5 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
            >
              {label}
              <span className="font-mono text-2xs opacity-75">{counts[value]}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Tooltip>
          <TooltipTrigger asChild>
            <span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="清理临时产物"
                disabled={cleaning || stale || offline}
                onClick={onCleanup}
              >
                <Trash2 />
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {cleaning
              ? '正在清理临时产物'
              : stale
                ? '状态核对中，暂时不能清理批量产物'
                : '删除过期的 trial 临时产物；草稿引用、排队与运行中的产物保留'}
          </TooltipContent>
        </Tooltip>
      </header>

      {loading && tasks.length === 0 ? (
        <div className="space-y-0" role="status" aria-busy="true" aria-label="任务载入中">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="flex items-center gap-6 border-b px-4 py-3.5 last:border-0">
              <Skeleton className="h-3 w-16" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3 w-1/3" />
                <Skeleton className="h-2.5 w-1/2" />
              </div>
              <Skeleton className="h-2.5 w-20" />
            </div>
          ))}
        </div>
      ) : tasks.length === 0 ? (
        <div className="flex flex-col items-center px-5 py-14 text-center">
          <span className="grid size-10 place-items-center rounded-full border bg-muted text-muted-foreground">
            <InboxIcon className="size-5" aria-hidden="true" />
          </span>
          <p className="mt-3 text-body font-medium">队列为空</p>
          <p className="mt-1 max-w-[360px] text-meta leading-relaxed text-muted-foreground">
            新建任务后，进度、结果与待确认的草稿会出现在这里。
          </p>
        </div>
      ) : visible.length === 0 ? (
        <p className="px-5 py-12 text-center text-meta text-muted-foreground">
          这个范围里没有任务。
        </p>
      ) : (
        <div>
          <Table className="min-w-[720px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-[112px] pl-4">状态</TableHead>
                <TableHead>任务</TableHead>
                <TableHead className="hidden w-[196px] md:table-cell">进度</TableHead>
                <TableHead className="hidden w-[96px] md:table-cell">体积</TableHead>
                <TableHead className="w-[104px] pr-4 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  position={positions.get(task.id) ?? null}
                  offline={offline}
                  onOpen={onOpen}
                  onCompare={onCompare}
                  onCancel={onCancel}
                  cancelling={cancelling.has(task.id)}
                />
              ))}
            </TableBody>
          </Table>
          {atLimit ? (
            <p className="border-t px-4 py-2.5 text-center text-meta text-muted-foreground">
              已达到载入上限（{MAX_TASK_LIMIT} 个任务），更早的任务未显示。
            </p>
          ) : hasMore ? (
            <div className="flex items-center justify-between gap-4 border-t px-4 py-2.5">
              <p className="text-meta text-muted-foreground">更早的任务尚未载入。</p>
              <Button variant="ghost" size="xs" disabled={loadingMore} onClick={onLoadMore}>
                {loadingMore ? '加载中…' : '加载更早'}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

function TaskRow({
  task,
  position,
  offline,
  onOpen,
  onCompare,
  onCancel,
  cancelling,
}: {
  task: TaskSummary;
  position: number | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onCompare: (id: string) => void;
  onCancel: (id: string) => void;
  cancelling: boolean;
}) {
  const percent = task.progress === null ? null : Math.round(task.progress * 100);
  const finishing = task.status === 'running' && isFinishingPhase(task.phase);
  const interrupted = task.status === 'failed' && task.error_code === 'interrupted';

  return (
    <TableRow className={`group hover:bg-accent ${rowAccent(task)}`}>
      <TableCell className="py-2.5 pl-4">
        <span className={`flex items-center gap-2 text-body-sm ${STATUS_TONE[task.status]}`}>
          <Dot tone={STATUS_DOT[task.status]} />
          <span className="truncate">
            {interrupted ? '中断' : finishing ? '收尾中' : STATUS_LABEL[task.status]}
          </span>
        </span>
      </TableCell>

      <TableCell className="max-w-0 py-2.5">
        <button
          type="button"
          className="block w-full min-w-0 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={`${task.id} · 打开详情`}
          onClick={() => onOpen(task.id)}
        >
          <span className="block truncate text-body font-medium">
            {task.source_name ?? task.id}
          </span>
          <span className="block truncate font-mono text-2xs text-muted-foreground">
            {task.id}
            {task.output_name === null ? '' : ` → ${task.output_name}`}
          </span>
        </button>
      </TableCell>

      <TableCell className="hidden py-2.5 md:table-cell">
        {task.status === 'running' ? (
          <>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-brand transition-[width] duration-500"
                style={{ width: `${percent ?? 0}%` }}
              />
            </div>
            <p className="mt-1 font-mono text-2xs whitespace-nowrap text-muted-foreground">
              {percent === null ? '进度未知' : `${percent}%`}
              {task.eta_seconds === null ? '' : ` · 剩 ${formatDuration(task.eta_seconds * 1000)}`}
              {task.speed === null ? '' : ` · ${task.speed.toFixed(2)}×`}
            </p>
          </>
        ) : (
          <span className="font-mono text-meta text-muted-foreground">
            {progressNote(task, position)}
          </span>
        )}
      </TableCell>

      <TableCell className="hidden py-2.5 md:table-cell">
        <ResultCell task={task} interrupted={interrupted} />
      </TableCell>

      <TableCell className="py-2.5 pr-4 text-right">
        <RowAction
          task={task}
          offline={offline}
          cancelling={cancelling}
          onOpen={onOpen}
          onCompare={onCompare}
          onCancel={onCancel}
        />
      </TableCell>
    </TableRow>
  );
}

function rowAccent(task: TaskSummary): string {
  switch (task.status) {
    case 'running':
      return 'bg-brand/5 shadow-[inset_2px_0_0_var(--brand)]';
    case 'draft':
      return 'shadow-[inset_2px_0_0_var(--attention)]';
    case 'failed':
      return 'shadow-[inset_2px_0_0_var(--destructive)]';
    default:
      return '';
  }
}

function progressNote(task: TaskSummary, position: number | null): string {
  if (task.status === 'draft') {
    return '未运行';
  }
  if (task.status === 'queued') {
    if (task.attempt > 1) {
      return `自动重试 ${task.attempt}/${MAX_TASK_ATTEMPTS}`;
    }
    return position === null ? '等待槽位' : `队列第 ${position} 位`;
  }
  return '—';
}

function ResultCell({ task, interrupted }: { task: TaskSummary; interrupted: boolean }) {
  if (task.status === 'done' && task.output_bytes !== null) {
    return <span className="font-mono text-body-sm">{formatBytes(task.output_bytes)}</span>;
  }
  if (task.status === 'done' && task.ssim !== null) {
    return (
      <span className="font-mono text-meta text-muted-foreground" title="SSIM">
        SSIM {task.ssim.toFixed(3)}
      </span>
    );
  }
  if (task.status === 'failed') {
    return (
      <span
        className="block truncate font-mono text-2xs text-destructive"
        title={
          interrupted
            ? '服务重启时任务正在运行，自动重试已用尽；请重新创建任务。'
            : (task.error_code ?? '失败')
        }
      >
        {interrupted ? '重启中断' : (task.error_code ?? '失败')}
      </span>
    );
  }
  return <span className="font-mono text-meta text-muted-foreground">—</span>;
}

function RowAction({
  task,
  offline,
  cancelling,
  onOpen,
  onCompare,
  onCancel,
}: {
  task: TaskSummary;
  offline: boolean;
  cancelling: boolean;
  onOpen: (id: string) => void;
  onCompare: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  if (task.status === 'draft') {
    return (
      <Button
        variant="outline"
        size="xs"
        className="border-attention/30 text-attention hover:bg-attention/10 hover:text-attention"
        onClick={() => onOpen(task.id)}
      >
        确认
      </Button>
    );
  }
  if (task.status === 'queued' || task.status === 'running') {
    return (
      <Button
        variant="ghost"
        size="xs"
        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
        disabled={cancelling || offline}
        onClick={() => onCancel(task.id)}
      >
        {cancelling ? '取消中' : '取消'}
      </Button>
    );
  }
  if (task.status === 'done' && task.kind === 'trial' && task.group_id !== null) {
    return (
      <Button variant="ghost" size="xs" onClick={() => onCompare(task.id)}>
        对照
      </Button>
    );
  }
  return (
    <span className="text-meta text-muted-foreground">
      {task.status === 'done' ? '已交付' : ''}
    </span>
  );
}
