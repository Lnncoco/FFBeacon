import { MAX_TASK_LIMIT, type TaskStatus, type TaskSummary } from '@ffbeacon/contract';
import { Button } from '@/components/ui/button';
import type { TaskStream } from '../lib/useTaskStream';
import { formatBytes, formatDuration } from './source-panel';
import { Card } from './ui';

interface TaskQueueProps {
  tasks: TaskSummary[];
  status: TaskStream['status'];
  hasMore: boolean;
  atLimit: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpen: (id: string) => void;
  onCancel: (id: string) => void;
  onCleanup: () => void;
  cancelling: ReadonlySet<string>;
  cleaning: boolean;
}

const STATUS_LABEL: Record<TaskStatus, string> = {
  draft: '草稿',
  rejected: '已驳回',
  queued: '排队中',
  running: '运行中',
  done: '完成',
  failed: '失败',
  canceled: '已取消',
};

const STATUS_DOT: Record<TaskStatus, string> = {
  draft: 'dot--idle',
  rejected: 'dot--warn',
  queued: 'dot--idle',
  running: 'dot--live',
  done: 'dot--ok',
  failed: 'dot--danger',
  canceled: 'dot--idle',
};

/** Live queue from `/api/events`; rows only carry `TaskSummary`. */
export function TaskQueue({
  tasks,
  status,
  hasMore,
  atLimit,
  loadingMore,
  onLoadMore,
  onOpen,
  onCancel,
  onCleanup,
  cancelling,
  cleaning,
}: TaskQueueProps) {
  const drafts = tasks.filter((task) => task.status === 'draft').length;
  const running = tasks.filter((task) => task.status === 'running').length;
  const queued = tasks.filter((task) => task.status === 'queued').length;
  const total = hasMore || atLimit ? `已载入 ${tasks.length}` : `共 ${tasks.length}`;
  const counts =
    tasks.length === 0
      ? '暂无任务'
      : `${drafts > 0 ? `待确认 ${drafts} · ` : ''}运行 ${running} · 排队 ${queued} · ${total}`;

  return (
    <Card
      index="03"
      label="QUEUE"
      title="任务队列"
      subtitle={counts}
      id="queue"
      bodyClassName="px-0 py-0"
      actions={
        <Button
          variant="ghost"
          size="xs"
          disabled={cleaning}
          onClick={onCleanup}
          title="删除过期的 trial 临时产物；草稿引用、排队与运行中的产物保留"
        >
          {cleaning ? '清理中…' : '清理临时产物'}
        </Button>
      }
    >
      {status === 'polling' ? (
        <p className="border-b border-[color:var(--line)] bg-[rgba(154,103,0,0.06)] px-5 py-2 text-[12px] text-[var(--warn)]">
          实时通道断开，正在轮询。
        </p>
      ) : null}

      {tasks.length === 0 ? (
        <p className="px-5 py-8 text-[13px] text-[var(--muted-2)]">
          队列为空。探测源文件并创建第一个试编码后，进度与结果会实时出现在这里。
        </p>
      ) : (
        <div className="overflow-x-auto">
          <div className="min-w-[720px]">
            <div className="flex items-center gap-4 border-b border-[color:var(--line)] px-5 py-2.5">
              <span className="w-[96px] shrink-0 text-[12px] text-[var(--faint)]">状态</span>
              <span className="min-w-0 flex-1 text-[12px] text-[var(--faint)]">任务</span>
              <span className="hidden w-[200px] shrink-0 text-[12px] text-[var(--faint)] md:block">
                进度
              </span>
              <span className="hidden w-[104px] shrink-0 text-[12px] text-[var(--faint)] sm:block">
                结果
              </span>
              <span className="w-[96px] shrink-0 text-right text-[12px] text-[var(--faint)]">
                操作
              </span>
            </div>

            <ul className="divide-y divide-[color:var(--line)]">
              {tasks.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  onOpen={onOpen}
                  onCancel={onCancel}
                  cancelling={cancelling.has(task.id)}
                />
              ))}
            </ul>

            {atLimit ? (
              <p className="border-t border-[color:var(--line)] px-5 py-2.5 text-[12px] text-[var(--faint)]">
                已达到载入上限（{MAX_TASK_LIMIT} 个任务），更早的任务未显示。
              </p>
            ) : hasMore ? (
              <div className="flex items-center justify-between gap-4 border-t border-[color:var(--line)] px-5 py-2.5">
                <p className="text-[12px] text-[var(--faint)]">更早的任务尚未载入。</p>
                <Button variant="ghost" size="xs" disabled={loadingMore} onClick={onLoadMore}>
                  {loadingMore ? '加载中…' : '加载更早'}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </Card>
  );
}

function TaskRow({
  task,
  onOpen,
  onCancel,
  cancelling,
}: {
  task: TaskSummary;
  onOpen: (id: string) => void;
  onCancel: (id: string) => void;
  cancelling: boolean;
}) {
  const cancellable = task.status === 'queued' || task.status === 'running';
  const percent = task.progress === null ? null : Math.round(task.progress * 100);
  const progressText =
    percent === null
      ? '—'
      : `${percent}%${task.speed === null ? '' : ` · ${task.speed.toFixed(2)}x`}`;

  return (
    <li className="flex items-center gap-4 px-5 py-3.5 transition-colors hover:bg-[rgba(31,35,40,0.025)]">
      <span className="flex w-[96px] shrink-0 items-center gap-2 text-[12.5px] text-[var(--muted-2)]">
        <span className={`dot ${STATUS_DOT[task.status]}`} />
        <span className="truncate">{STATUS_LABEL[task.status]}</span>
      </span>

      <button
        type="button"
        className="min-w-0 flex-1 text-left"
        onClick={() => onOpen(task.id)}
        title={task.id}
      >
        <div className="flex items-baseline gap-2">
          <span className="truncate text-[13.5px] font-medium text-[var(--fg)]">
            {task.source_name ?? task.id}
          </span>
          <span className="shrink-0 rounded border border-[color:var(--line-strong)] px-1 py-px font-mono text-[10px] tracking-[0.06em] text-[var(--faint)] uppercase">
            {task.kind}
          </span>
        </div>
        <div className="mt-1 flex items-baseline gap-2 font-mono text-[11.5px] text-[var(--faint)]">
          <span className="truncate">{task.id}</span>
          {task.output_name ? <span className="truncate">→ {task.output_name}</span> : null}
          {task.status === 'running' ? (
            <span className="shrink-0 text-[var(--live)] md:hidden">{progressText}</span>
          ) : null}
        </div>
      </button>

      <div className="hidden w-[200px] shrink-0 md:block">
        {task.status === 'running' ? (
          <>
            <div className="progress">
              <i style={{ width: `${percent ?? 0}%` }} />
            </div>
            <p className="mt-1.5 font-mono text-[11.5px] whitespace-nowrap text-[var(--muted-2)]">
              {progressText}
              {task.eta_seconds === null ? '' : ` · 剩 ${formatDuration(task.eta_seconds * 1000)}`}
            </p>
          </>
        ) : (
          <span className="font-mono text-[12px] text-[var(--faint)]">—</span>
        )}
      </div>

      <div className="hidden w-[104px] shrink-0 sm:block">
        <ResultCell task={task} />
      </div>

      <div className="flex w-[96px] shrink-0 items-center justify-end gap-1">
        <Button variant="ghost" size="xs" onClick={() => onOpen(task.id)}>
          详情
        </Button>
        {cancellable ? (
          <Button
            variant="ghost"
            size="xs"
            className="text-[var(--danger)] hover:bg-[rgba(207,34,46,0.08)] hover:text-[var(--danger)]"
            disabled={cancelling}
            onClick={() => onCancel(task.id)}
          >
            {cancelling ? '取消中' : '取消'}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function ResultCell({ task }: { task: TaskSummary }) {
  if (task.status === 'done' && task.output_bytes !== null) {
    return (
      <span className="font-mono text-[12.5px] text-[var(--fg)]">
        {formatBytes(task.output_bytes)}
      </span>
    );
  }
  if (task.status === 'failed' && task.error_code !== null) {
    return (
      <span
        className="block truncate font-mono text-[11.5px] text-[var(--danger)]"
        title={task.error_code}
      >
        {task.error_code}
      </span>
    );
  }
  if (task.status === 'queued') {
    return <span className="text-[12px] text-[var(--faint)]">等待槽位</span>;
  }
  if (task.status === 'draft') {
    return <span className="text-[12px] text-[var(--warn)]">待确认</span>;
  }
  return <span className="font-mono text-[12px] text-[var(--faint)]">—</span>;
}
