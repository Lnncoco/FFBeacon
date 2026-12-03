import type { PublicInfoData, TaskSummary, TmpUsageData } from '@ffbeacon/contract';
import { ArrowRight, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import type { TaskStream } from '../hooks/useTaskStream';
import { formatBytes, formatDuration } from '../lib/format';
import { isFinishingPhase, phaseLabel } from '../lib/taskPhase';
import { Pill } from './layout';

interface RunPanelProps {
  tasks: TaskSummary[];
  counts: PublicInfoData['counts'] | null;
  status: TaskStream['status'];
  stale: boolean;
  /** Null while unknown; the line hides instead of inventing a number. */
  tmpUsage: TmpUsageData | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  onCleanup: () => void;
}

/**
 * One panel answers the queue's only question — what happens next — in four
 * states that share a structure, so the layout never jumps between them.
 */
export function RunPanel({
  tasks,
  counts,
  status,
  stale,
  tmpUsage,
  onOpen,
  onNew,
  onCleanup,
}: RunPanelProps) {
  const runningTasks = tasks.filter((task) => task.status === 'running');
  const running = runningTasks[0] ?? null;
  const secondaryRunning = runningTasks.slice(1);
  const drafts = tasks.filter((task) => task.status === 'draft');
  const queued = tasks
    .filter((task) => task.status === 'queued')
    .sort((left, right) => left.seq - right.seq);
  const done = tasks.filter((task) => task.status === 'done').length;
  const failed = tasks.filter((task) => task.status === 'failed').length;
  const problems = tasks.filter(
    (task) => task.status === 'failed' || task.status === 'rejected',
  ).length;
  const loading = tasks.length === 0 && counts !== null && hasWork(counts);
  const offline = status === 'offline';
  const lastDone = tasks.find((task) => task.status === 'done') ?? null;
  const stats = {
    running: runningTasks.length,
    queued: queued.length,
    drafts: drafts.length,
    problems,
  };

  const snapshot = !offline && stale ? <Pill tone="warn">核对中</Pill> : null;

  const content = (() => {
    if (running !== null) {
      const percent = running.progress === null ? null : Math.round(running.progress * 100);
      const finishing = isFinishingPhase(running.phase);
      return {
        tone: 'live' as const,
        label: finishing ? '收尾中' : '运行中',
        kind: running.kind === 'trial' ? '试编码' : '交付渲染',
        title: running.source_name ?? running.id,
        mono: `${running.id}${running.output_name === null ? '' : ` → ${running.output_name}`}`,
        nextLabel: '接下来',
        next: queued[0]?.source_name ?? '队列空',
        body: (
          <>
            <div className="mt-3 flex items-center gap-3">
              <span className="w-12 shrink-0 font-mono text-title font-medium">
                {percent === null ? '—' : `${percent}%`}
              </span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-brand transition-[width] duration-500"
                  style={{ width: `${percent ?? 0}%` }}
                />
              </div>
            </div>
            <p className="mt-1.5 truncate text-meta text-muted-foreground">
              {phaseLabel(running.phase) ?? '运行中'}
              {running.speed === null ? '' : ` · ${running.speed.toFixed(2)}×`}
              {running.eta_seconds === null
                ? ''
                : ` · 剩 ${formatDuration(running.eta_seconds * 1000)}`}
              {running.output_bytes === null
                ? ''
                : ` · 已写入 ${formatBytes(running.output_bytes)}`}
            </p>
            {secondaryRunning.length > 0 ? (
              <ul className="mt-2.5 space-y-1.5 border-t border-dashed pt-2">
                {secondaryRunning.map((extra) => {
                  const pct = extra.progress === null ? null : Math.round(extra.progress * 100);
                  return (
                    <li key={extra.id} className="flex items-center gap-2 text-2xs">
                      <span
                        className="size-1.5 shrink-0 rounded-full bg-brand"
                        aria-hidden="true"
                      />
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left font-mono text-muted-foreground hover:text-foreground"
                        onClick={() => onOpen(extra.id)}
                      >
                        {extra.source_name ?? extra.id}
                      </button>
                      <span className="shrink-0 font-mono tabular-nums text-foreground">
                        {pct === null ? '—' : `${pct}%`}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </>
        ),
        actions: (
          <Button variant="outline" size="sm" onClick={() => onOpen(running.id)}>
            打开详情
          </Button>
        ),
      };
    }

    if (drafts.length > 0) {
      const first = drafts[0] as TaskSummary;
      return {
        tone: 'attention' as const,
        label: '待确认',
        kind: '草稿不会自动运行',
        title: first.source_name ?? first.id,
        mono: `${first.id} · ${first.kind === 'render' ? '交付草稿' : '试编码草稿'}`,
        nextLabel: '下一步',
        next: '打开草稿，确认输出路径',
        body: (
          <p className="mt-1.5 text-body-sm text-muted-foreground">
            确认后才写入输出路径。
            {drafts.length > 1 ? `另有 ${drafts.length - 1} 份在同一列表里。` : ''}
          </p>
        ),
        actions: (
          <Button size="sm" onClick={() => onOpen(first.id)}>
            去确认
          </Button>
        ),
      };
    }

    if (queued.length > 0) {
      const next = queued[0] as TaskSummary;
      return {
        tone: 'idle' as const,
        label: '排队中',
        kind: `${queued.length} 个任务等待槽位`,
        title: next.source_name ?? next.id,
        mono: `${next.id}${next.output_name === null ? '' : ` → ${next.output_name}`}`,
        nextLabel: '其后',
        next: queued[1]?.source_name ?? '队列空',
        body: (
          <p className="mt-1.5 text-body-sm text-muted-foreground">
            按创建顺序执行，前一个结束后自动开始下一个。
          </p>
        ),
        actions: (
          <Button variant="outline" size="sm" onClick={() => onOpen(next.id)}>
            查看任务
          </Button>
        ),
      };
    }

    return {
      tone: 'idle' as const,
      label: loading ? '载入中' : offline ? '连接中断' : '待命',
      kind: loading ? '正在读取任务' : offline ? '断线前快照' : `${done} 完成 · ${failed} 失败`,
      title: loading ? '正在读取任务…' : offline ? '连接中断' : '队列空闲',
      mono: loading
        ? '请稍候'
        : offline
          ? '正在重试；内容可能不是最新'
          : lastDone === null
            ? '选一个源文件，试一版参数'
            : `上一个成品：${lastDone.source_name ?? lastDone.id}${
                lastDone.output_bytes === null ? '' : ` · ${formatBytes(lastDone.output_bytes)}`
              }`,
      nextLabel: '下一步',
      next: offline ? '等待连接' : '新建任务',
      body: null,
      actions: offline ? null : (
        <Button size="sm" onClick={onNew}>
          新建任务
          <ArrowRight data-icon="inline-end" />
        </Button>
      ),
    };
  })();

  return (
    <section
      className="page-in overflow-hidden rounded-xl border bg-card"
      aria-busy={loading || undefined}
    >
      <div className="grid lg:grid-cols-[minmax(0,1fr)_248px]">
        <div className="min-w-0 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={content.tone}>{content.label}</Pill>
            <span className="truncate text-meta text-muted-foreground">{content.kind}</span>
            {snapshot}
          </div>
          <h2 className="mt-2 truncate text-title font-semibold tracking-tight">{content.title}</h2>
          <p className="mt-0.5 truncate font-mono text-meta text-muted-foreground">
            {content.mono}
          </p>
          {content.body}
          {content.actions ? <div className="mt-4">{content.actions}</div> : null}
        </div>
        <div className="flex flex-col justify-between gap-3 border-t bg-muted/30 p-4 lg:border-t-0 lg:border-l">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
            <QueueStat label="运行" value={stats.running} tone="live" />
            <QueueStat label="排队" value={stats.queued} />
            <QueueStat label="待确认" value={stats.drafts} tone="attention" />
            <QueueStat label="异常" value={stats.problems} tone="danger" />
          </dl>
          {tmpUsage !== null ? <TempMeter usage={tmpUsage} onCleanup={onCleanup} /> : null}
          {lastDone !== null && running === null ? (
            <p
              className="truncate text-2xs text-muted-foreground"
              title={lastDone.source_name ?? lastDone.id}
            >
              最近完成{' '}
              <span className="font-mono text-foreground">
                {lastDone.source_name ?? lastDone.id}
              </span>
            </p>
          ) : null}
          {drafts.length > 0 && running !== null ? (
            <button
              type="button"
              onClick={() => onOpen(drafts[0].id)}
              className="flex items-center justify-between gap-2 rounded-lg border border-attention/30 bg-attention/10 px-2.5 py-1.5 text-left text-2xs text-attention transition-colors hover:bg-attention/15"
            >
              <span>有 {drafts.length} 份交付草稿待确认</span>
              <span className="shrink-0 font-medium">查看 →</span>
            </button>
          ) : null}
          <div className="border-t border-dashed pt-2.5 text-2xs text-muted-foreground">
            <span>{content.nextLabel} </span>
            <span className="line-clamp-2 break-all text-foreground">{content.next}</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function QueueStat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: 'live' | 'attention' | 'danger';
}) {
  const color =
    value === 0
      ? 'text-muted-foreground'
      : tone === 'live'
        ? 'text-brand'
        : tone === 'attention'
          ? 'text-attention'
          : tone === 'danger'
            ? 'text-destructive'
            : 'text-foreground';
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className={cn('mt-0.5 font-mono text-title font-medium tabular-nums', color)}>{value}</dd>
    </div>
  );
}

/** Temp footprint next to the queue stats; cleanup lives one click away. */
function TempMeter({ usage, onCleanup }: { usage: TmpUsageData; onCleanup: () => void }) {
  const percent =
    usage.limit_bytes <= 0
      ? 0
      : Math.min(100, Math.round((usage.used_bytes / usage.limit_bytes) * 100));
  const heavy = percent >= 80;
  return (
    <div className="rounded-lg border bg-card px-2.5 py-1.5">
      <div className="flex items-center justify-between gap-2 text-2xs">
        <span className="text-muted-foreground">临时空间</span>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          title="清理临时产物；固定产物与草稿引用会保留"
          onClick={onCleanup}
        >
          <Trash2 className="size-3" aria-hidden="true" />
          清理
        </button>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted">
        <div
          className={cn('h-full rounded-full', heavy ? 'bg-warning' : 'bg-brand/70')}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p
        className={cn('mt-1 font-mono text-2xs', heavy ? 'text-warning' : 'text-muted-foreground')}
      >
        {formatBytes(usage.used_bytes)} / {formatBytes(usage.limit_bytes)}
      </p>
    </div>
  );
}

function hasWork(counts: PublicInfoData['counts']): boolean {
  return counts.running + counts.queued + counts.drafts > 0;
}
