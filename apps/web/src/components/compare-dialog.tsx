import type { TaskDetail, TaskStatus, TaskSummary } from '@ffbeacon/contract';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  type ApiError,
  createRender,
  fetchTask,
  listTasksByGroup,
  taskFileUrl,
  taskThumbnailUrl,
  toApiError,
} from '../lib/api';
import {
  buildCompareColumns,
  COMPARE_COLUMN_LIMIT,
  type CompareColumn,
  type CompareEntry,
  orderCompareEntries,
} from '../lib/compare';
import { formatBytes } from '../lib/format';
import { Pill, type PillTone } from './layout';

interface CompareDialogProps {
  groupId: string;
  currentTaskId: string;
  sourceName: string | null;
  onClose: () => void;
  onOpen: (id: string) => void;
  onMutated: () => void;
}

const STATUS_LABEL: Record<TaskStatus, string> = {
  draft: '草稿',
  rejected: '驳回',
  queued: '排队',
  running: '运行',
  done: '完成',
  failed: '失败',
  canceled: '取消',
};

const STATUS_TONE: Record<TaskStatus, PillTone> = {
  draft: 'warn',
  rejected: 'danger',
  queued: 'idle',
  running: 'live',
  done: 'ok',
  failed: 'danger',
  canceled: 'idle',
};

/**
 * Side-by-side trial comparison (implementation plan T1.2). It reads the same
 * group/task endpoints as the detail drawer; the only write is a render draft,
 * which still needs human review before it can run.
 */
export function CompareDialog({
  groupId,
  currentTaskId,
  sourceName,
  onClose,
  onOpen,
  onMutated,
}: CompareDialogProps) {
  const [tasks, setTasks] = useState<TaskSummary[] | null>(null);
  const [details, setDetails] = useState<Map<string, TaskDetail>>(new Map());
  const [detailErrors, setDetailErrors] = useState<ReadonlySet<string>>(new Set());
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [candidate, setCandidate] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [brokenThumbs, setBrokenThumbs] = useState<ReadonlySet<string>>(new Set());

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey is the explicit retry trigger
  useEffect(() => {
    let stopped = false;
    setTasks(null);
    setLoadError(null);
    setDetails(new Map());
    setDetailErrors(new Set());
    setPlayingId(null);
    setBrokenThumbs(new Set());
    void listTasksByGroup(groupId)
      .then((page) => {
        if (!stopped) {
          setTasks(page.tasks.filter((task) => task.kind === 'trial'));
        }
      })
      .catch((cause: unknown) => {
        if (!stopped) {
          setLoadError(toApiError(cause));
        }
      });
    return () => {
      stopped = true;
    };
  }, [groupId, reloadKey]);

  useEffect(() => {
    if (tasks === null) {
      return;
    }
    let stopped = false;
    const visible = orderCompareEntries(tasks).slice(0, COMPARE_COLUMN_LIMIT);
    for (const task of visible) {
      void fetchTask(task.id)
        .then((detail) => {
          if (stopped) {
            return;
          }
          setDetails((previous) => {
            const next = new Map(previous);
            next.set(task.id, detail);
            return next;
          });
        })
        .catch(() => {
          if (stopped) {
            return;
          }
          setDetailErrors((previous) => {
            const next = new Set(previous);
            next.add(task.id);
            return next;
          });
        });
    }
    return () => {
      stopped = true;
    };
  }, [tasks]);

  const entries = useMemo<CompareEntry[]>(() => {
    return (tasks ?? []).map((task) => ({
      id: task.id,
      created_at: task.created_at,
      status: task.status,
      kind: task.kind,
      summarySsim: task.ssim,
      summaryOutputBytes: task.output_bytes,
      summaryFinishedAt: task.finished_at,
      summaryProgress: task.progress,
      summaryErrorCode: task.error_code,
      detail: details.get(task.id) ?? null,
    }));
  }, [tasks, details]);

  const columns = useMemo(() => buildCompareColumns(entries), [entries]);
  const hiddenCount = Math.max(0, (tasks?.length ?? 0) - columns.length);

  useEffect(() => {
    if (candidate !== null) {
      return;
    }
    if (columns.some((column) => column.id === currentTaskId && column.canDerive)) {
      setCandidate(currentTaskId);
    }
  }, [candidate, columns, currentTaskId]);

  const resolutions = new Set(
    columns.map((column) => column.resolution).filter((value): value is string => value !== null),
  );
  const comparable = resolutions.size <= 1;
  const ssimValues = columns
    .filter((column) => column.canDerive && column.ssim !== null)
    .map((column) => column.ssim as number);
  const bestSsim = comparable && ssimValues.length > 1 ? Math.max(...ssimValues) : null;
  const sizeValues = columns
    .filter((column) => column.status === 'done' && column.outputBytes !== null)
    .map((column) => column.outputBytes as number);
  const smallestBytes = comparable && sizeValues.length > 1 ? Math.min(...sizeValues) : null;
  const hasWarnings = columns.some((column) => column.warnings.length > 0);
  const hasErrors = columns.some((column) => column.errorCode !== null);
  const sourceDetail = useMemo(() => {
    for (const column of columns) {
      const item = details.get(column.id);
      if (item?.media) {
        return item.media;
      }
    }
    return null;
  }, [columns, details]);
  const sourceBytes = sourceDetail?.facts.size ?? null;
  const candidateLabel =
    candidate === null ? null : (columns.find((column) => column.id === candidate)?.label ?? null);

  const derive = async (): Promise<void> => {
    if (candidate === null || creating) {
      return;
    }
    setCreating(true);
    setActionError(null);
    try {
      const created = await createRender({ from_trial: candidate, created_by: 'user' });
      setCreating(false);
      onMutated();
      onClose();
      onOpen(created.id);
    } catch (cause) {
      setCreating(false);
      setActionError(toApiError(cause));
    }
  };

  return (
    <section
      aria-labelledby="compare-title"
      className="page-in flex min-h-[calc(100vh-200px)] flex-col overflow-hidden rounded-xl border border-border bg-card"
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="min-w-0">
          <p className="text-meta leading-relaxed text-muted-foreground">
            同源试编码 · 按创建时间排列
          </p>
          <h1
            id="compare-title"
            className="mt-1 truncate text-page font-semibold tracking-tight text-foreground"
          >
            {sourceName ?? '同源试编码'}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
            <span>
              组 <span className="font-mono">{groupId}</span>
            </span>
            <span>{tasks === null ? '载入中' : `${tasks.length} 条 trial`}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            disabled={candidate === null || creating || columns.length < 2}
            onClick={() => void derive()}
          >
            {creating
              ? '创建中…'
              : candidateLabel === null
                ? '选择候选后创建交付'
                : `用 ${candidateLabel} 创建交付`}
          </Button>
          <Button variant="outline" size="sm" onClick={onClose}>
            返回任务
          </Button>
        </div>
      </header>

      {actionError ? (
        <Alert
          variant="destructive"
          className="rounded-none border-x-0 border-t-0 border-b border-destructive/30 bg-destructive/10 px-5 py-2.5 text-destructive"
        >
          <AlertTitle>无法创建交付草稿：{actionError.message}</AlertTitle>
          <AlertDescription className="text-muted-foreground">{actionError.hint}</AlertDescription>
        </Alert>
      ) : null}

      {!comparable &&
      columns.some((column) => column.ssim !== null || column.outputBytes !== null) ? (
        <div className="border-b border-warning/30 bg-warning/10 px-5 py-2 text-meta leading-relaxed text-warning">
          分辨率不同：SSIM / PSNR / 体积只列原始数值，不标记“最高/最小”，也不作为自动推荐。
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto">
        {loadError ? (
          <div className="grid h-full place-items-center px-6 py-12 text-center">
            <div>
              <p className="text-body-sm font-medium text-destructive">
                无法读取同组任务：{loadError.message}
              </p>
              <p className="mt-1 text-meta text-muted-foreground">{loadError.hint}</p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => setReloadKey((key) => key + 1)}
              >
                重试
              </Button>
            </div>
          </div>
        ) : tasks === null ? (
          <CompareSkeleton />
        ) : columns.length < 2 ? (
          <div className="grid h-full place-items-center px-6 py-12 text-center">
            <div>
              <p className="text-body-sm font-medium text-foreground">
                至少需要 2 条 trial 才能对照。
              </p>
              <p className="mx-auto mt-1 max-w-[420px] text-meta leading-relaxed text-muted-foreground">
                同一次试编码创建的任务会在同一个组里。复制参数再建一条，就能并排比较体积与画质。
              </p>
              <Button variant="outline" size="sm" className="mt-3" onClick={onClose}>
                返回任务
              </Button>
            </div>
          </div>
        ) : (
          <div className="p-4 sm:p-5">
            {hiddenCount > 0 ? (
              <p className="mb-2 text-meta text-muted-foreground">
                组内有 {tasks.length} 条 trial，这里只并排前 {COMPARE_COLUMN_LIMIT}{' '}
                条；其余可在同组列表打开。
              </p>
            ) : null}
            {sourceDetail !== null ? (
              <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-lg border bg-muted/30 px-4 py-2.5 text-meta">
                <span className="font-medium text-foreground">原片基准</span>
                <span className="font-mono text-muted-foreground">
                  {sourceDetail.facts.display_width !== null &&
                  sourceDetail.facts.display_height !== null
                    ? `${sourceDetail.facts.display_width}×${sourceDetail.facts.display_height}`
                    : '—'}
                </span>
                <span className="font-mono text-muted-foreground">
                  {sourceDetail.facts.video_codec ?? '—'} · {sourceDetail.facts.pix_fmt ?? '—'}
                </span>
                <span className="font-mono text-muted-foreground">
                  {sourceDetail.facts.bitrate === null
                    ? '码率 —'
                    : `${Math.round(sourceDetail.facts.bitrate / 1000)} kbps`}
                </span>
                <span className="font-mono font-medium text-foreground">
                  {sourceBytes === null ? '体积 —' : formatBytes(sourceBytes)}
                </span>
                {sourceDetail.facts.hdr ? <Pill tone="warn">HDR 原片</Pill> : null}
              </div>
            ) : null}
            <div
              className="grid items-start gap-x-2 gap-y-0"
              style={{
                gridTemplateColumns: `116px repeat(${columns.length}, minmax(140px, 1fr))`,
              }}
            >
              <div />
              {columns.map((column) => (
                <ColumnHeader
                  key={column.id}
                  column={column}
                  current={column.id === currentTaskId}
                  selected={column.id === candidate}
                  detailPending={!details.has(column.id) && !detailErrors.has(column.id)}
                  detailFailed={detailErrors.has(column.id)}
                  bestSsim={bestSsim}
                  smallestBytes={smallestBytes}
                  onSelect={() => {
                    setCandidate(column.id);
                    setActionError(null);
                  }}
                />
              ))}

              <Row label="画面">
                {columns.map((column) => (
                  <div key={column.id} className="min-w-0 border-t border-border py-2.5">
                    <Preview
                      column={column}
                      playing={playingId === column.id}
                      broken={brokenThumbs.has(column.id)}
                      onPlay={() => setPlayingId(column.id)}
                      onBroken={() =>
                        setBrokenThumbs((previous) => {
                          const next = new Set(previous);
                          next.add(column.id);
                          return next;
                        })
                      }
                    />
                  </div>
                ))}
              </Row>

              <Row label="编码">
                {columns.map((column) => (
                  <Cell key={column.id}>{encodingLabel(column) ?? <Dash />}</Cell>
                ))}
              </Row>

              <Row label="速度">
                {columns.map((column) => (
                  <Cell key={column.id}>{column.speed ?? <Dash />}</Cell>
                ))}
              </Row>

              <Row label="分辨率">
                {columns.map((column) => (
                  <Cell key={column.id}>
                    {column.resolution === null && column.fps === null ? (
                      <Dash />
                    ) : (
                      [column.resolution, column.fps === null ? null : `${column.fps}fps`]
                        .filter(Boolean)
                        .join(' · ')
                    )}
                  </Cell>
                ))}
              </Row>

              <Row label="音频">
                {columns.map((column) => (
                  <Cell key={column.id}>{column.audio ?? <Dash />}</Cell>
                ))}
              </Row>

              <Row label="封装">
                {columns.map((column) => (
                  <Cell key={column.id}>{column.container ?? <Dash />}</Cell>
                ))}
              </Row>

              <Row label="体积">
                {columns.map((column) => {
                  const delta =
                    column.outputBytes !== null && sourceBytes !== null && sourceBytes > 0
                      ? Math.round(((column.outputBytes - sourceBytes) / sourceBytes) * 100)
                      : null;
                  return (
                    <Cell key={column.id} mono>
                      {column.outputBytes === null ? (
                        <Dash />
                      ) : (
                        <span className="inline-flex flex-wrap items-baseline gap-1.5">
                          <span>{formatBytes(column.outputBytes)}</span>
                          {delta !== null ? (
                            <span
                              className={`text-2xs ${delta <= 0 ? 'text-success' : 'text-warning'}`}
                            >
                              ({delta > 0 ? `+${delta}%` : `${delta}%`})
                            </span>
                          ) : null}
                        </span>
                      )}
                    </Cell>
                  );
                })}
              </Row>

              <Row label="实际码率">
                {columns.map((column) => (
                  <Cell key={column.id} mono>
                    {column.bitrateKbps === null ? (
                      <Dash />
                    ) : (
                      `${Math.round(column.bitrateKbps)} kbps`
                    )}
                  </Cell>
                ))}
              </Row>

              <Row label="SSIM">
                {columns.map((column) => (
                  <Cell key={column.id} mono>
                    {column.ssim === null ? <Dash /> : column.ssim.toFixed(4)}
                  </Cell>
                ))}
              </Row>

              <Row label="PSNR">
                {columns.map((column) => (
                  <Cell key={column.id} mono>
                    {column.psnr === null ? <Dash /> : `${column.psnr.toFixed(2)} dB`}
                  </Cell>
                ))}
              </Row>

              <Row label="完成时间">
                {columns.map((column) => (
                  <Cell key={column.id} mono>
                    {column.finishedAt === null ? <Dash /> : formatWhen(column.finishedAt)}
                  </Cell>
                ))}
              </Row>

              {hasWarnings ? (
                <Row label="告警">
                  {columns.map((column) => (
                    <Cell key={column.id}>
                      {column.warnings.length === 0 ? (
                        <Dash />
                      ) : (
                        <ul className="space-y-1">
                          {column.warnings.map((warning) => (
                            <li key={warning} className="text-2xs leading-snug text-warning">
                              {warning}
                            </li>
                          ))}
                        </ul>
                      )}
                    </Cell>
                  ))}
                </Row>
              ) : null}

              {hasErrors ? (
                <Row label="错误">
                  {columns.map((column) => (
                    <Cell key={column.id}>
                      {column.errorCode === null ? (
                        <Dash />
                      ) : (
                        <div>
                          <p className="font-mono text-meta text-destructive">{column.errorCode}</p>
                          {column.errorHint ? (
                            <p className="mt-0.5 text-2xs leading-snug text-muted-foreground">
                              {column.errorHint}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </Cell>
                  ))}
                </Row>
              ) : null}
            </div>
            <p className="mt-4 border-t border-border pt-3 text-meta leading-relaxed text-muted-foreground">
              选择候选后创建的是交付草稿：还要在草稿里核对输出路径并确认，才会真正渲染。
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

function ColumnHeader({
  column,
  current,
  selected,
  detailPending,
  detailFailed,
  bestSsim,
  smallestBytes,
  onSelect,
}: {
  column: CompareColumn;
  current: boolean;
  selected: boolean;
  detailPending: boolean;
  detailFailed: boolean;
  bestSsim: number | null;
  smallestBytes: number | null;
  onSelect: () => void;
}) {
  const progress = column.progress === null ? null : Math.round(column.progress * 100);
  return (
    <div
      className={`min-w-0 rounded-lg border px-2.5 py-2.5 ${
        selected
          ? 'border-brand bg-brand/10'
          : current
            ? 'border-border bg-muted/40'
            : 'border-border bg-card'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-body-sm font-semibold text-foreground">{column.label}</span>
        <Pill tone={STATUS_TONE[column.status]}>{STATUS_LABEL[column.status]}</Pill>
      </div>
      <p className="mt-1 truncate font-mono text-2xs text-muted-foreground" title={column.id}>
        …{column.id.slice(-6)}
        {current ? (
          <span className="ml-1.5 rounded-full border border-brand/35 bg-brand/10 px-1.5 font-sans text-2xs text-brand">
            当前
          </span>
        ) : null}
      </p>
      {column.paramsLabel === null ? null : (
        <p className="mt-0.5 truncate text-2xs text-muted-foreground" title={column.paramsLabel}>
          {column.paramsLabel}
        </p>
      )}

      {column.status === 'running' ? (
        <div className="mt-2">
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-brand transition-[width] duration-500"
              style={{ width: `${Math.max(0, Math.min(100, progress ?? 0))}%` }}
            />
          </div>
          <p className="mt-1 text-2xs text-muted-foreground">
            {progress === null ? '进度未知' : `${progress}%`}
          </p>
        </div>
      ) : null}

      {detailFailed ? (
        <p className="mt-1.5 text-2xs text-destructive">详情读取失败</p>
      ) : detailPending ? (
        <p className="mt-1.5 text-2xs text-muted-foreground">详情读取中…</p>
      ) : null}

      <div className="mt-2 flex min-h-[20px] flex-wrap gap-1">
        {bestSsim !== null && column.ssim === bestSsim ? <Pill tone="ok">最高 SSIM</Pill> : null}
        {smallestBytes !== null && column.outputBytes === smallestBytes ? (
          <Pill tone="warn">最小体积</Pill>
        ) : null}
      </div>

      <Button
        size="xs"
        variant={selected ? 'default' : 'outline'}
        className="mt-1 w-full"
        disabled={!column.canDerive}
        title={selectHint(column)}
        onClick={onSelect}
      >
        {selected ? '已设为候选' : column.canDerive ? '设为候选' : selectHint(column)}
      </Button>
    </div>
  );
}

function selectHint(column: CompareColumn): string | undefined {
  if (column.canDerive) {
    return undefined;
  }
  if (column.kind !== 'trial') {
    return '交付任务不能作为试编码候选';
  }
  switch (column.status) {
    case 'running':
      return '运行中，完成后再选';
    case 'queued':
      return '排队中，完成后再选';
    case 'failed':
      return '失败任务不能作为候选';
    case 'canceled':
      return '已取消，不能作为候选';
    default:
      return '草稿不能作为候选';
  }
}

function Preview({
  column,
  playing,
  broken,
  onPlay,
  onBroken,
}: {
  column: CompareColumn;
  playing: boolean;
  broken: boolean;
  onPlay: () => void;
  onBroken: () => void;
}) {
  if (column.status !== 'done') {
    return (
      <div className="stage grid place-items-center">
        <span className="text-2xs text-muted-foreground">
          {column.status === 'running' ? '运行中，暂无画面' : '暂无画面'}
        </span>
      </div>
    );
  }
  if (playing) {
    return (
      <div className="stage">
        {broken ? (
          <div className="relative h-full w-full">
            <img
              className="h-full w-full object-contain"
              src={taskThumbnailUrl(column.id)}
              alt={`${column.label} 缩略图`}
            />
            <span className="absolute inset-x-2 bottom-2 rounded bg-black/75 px-2 py-1 text-center text-2xs text-white/90">
              浏览器无法直播此编码/封装，请点右上角「返回任务」查看文件位置
            </span>
          </div>
        ) : (
          <>
            {/* biome-ignore lint/a11y/useMediaCaption: local trial artifact has no caption track */}
            <video
              className="absolute inset-0 h-full w-full object-contain"
              controls
              autoPlay
              preload="metadata"
              poster={taskThumbnailUrl(column.id)}
              src={taskFileUrl(column.id)}
              onError={onBroken}
            />
          </>
        )}
      </div>
    );
  }
  return (
    <div className="stage">
      <button
        type="button"
        className="group absolute inset-0 grid place-items-center"
        aria-label={`播放 ${column.label}`}
        onClick={onPlay}
      >
        {broken ? (
          <span className="text-2xs text-muted-foreground">播放（无缩略图）</span>
        ) : (
          <>
            <img
              className="h-full w-full object-contain"
              src={taskThumbnailUrl(column.id)}
              alt={`${column.label} 画面`}
              loading="lazy"
              onError={onBroken}
            />
            <span className="absolute grid size-9 place-items-center rounded-full bg-[rgba(0,0,0,0.62)] text-body-sm text-white shadow-sm transition-colors group-hover:bg-brand">
              ▶
            </span>
          </>
        )}
      </button>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <div className="sticky left-0 z-10 border-t border-border bg-card py-2.5 pr-3 text-meta text-muted-foreground">
        {label}
      </div>
      {children}
    </>
  );
}

function Cell({ children, mono = false }: { children: ReactNode; mono?: boolean }) {
  return (
    <div
      className={`min-w-0 border-t border-border py-2.5 text-meta leading-snug ${
        mono ? 'font-mono text-foreground' : 'text-muted-foreground'
      }`}
    >
      {children}
    </div>
  );
}

function Dash() {
  return <span className="text-muted-foreground">—</span>;
}

function CompareSkeleton() {
  return (
    <div className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-4">
      {['north', 'east', 'south', 'west'].map((slot) => (
        <div key={slot} className="space-y-2 rounded-lg border border-border p-3">
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-20" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      ))}
    </div>
  );
}

function encodingLabel(column: CompareColumn): string | null {
  if (column.codec === null) {
    return null;
  }
  if (column.quality !== null) {
    return `${column.codec} · CRF ${column.quality}`;
  }
  if (column.videoBitrateKbps !== null) {
    return `${column.codec} · ${column.videoBitrateKbps} kbps`;
  }
  return column.codec;
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
