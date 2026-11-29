import type {
  PublicInfoData,
  TaskSummary,
  TmpCleanupData,
  TmpCleanupMode,
  TmpUsageData,
  Warning,
} from '@ffbeacon/contract';
import { ENVELOPE_SCHEMA_VERSION, PARAMS_CONTRACT } from '@ffbeacon/contract';
import { Plus, Settings2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Toaster } from '@/components/ui/sonner';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { CleanupDialog } from './components/cleanup-dialog';
import { ComparePage } from './components/compare-page';
import { GuidePage } from './components/guide-page';
import { Dot, Panel, Pill } from './components/layout';
import { LogPeek } from './components/log-peek';
import { RunPanel } from './components/run-panel';
import { SettingsDialog } from './components/settings-dialog';
import { formatBytes, SourcePanel } from './components/source-panel';
import { type Step, StepRail } from './components/step-rail';
import { TaskDialog } from './components/task-dialog';
import { TaskQueue } from './components/task-queue';
import { ThemeToggle } from './components/theme-toggle';
import { TrialForm } from './components/trial-form';
import {
  type ApiError,
  cancelTask,
  cleanupTmp,
  fetchInfo,
  fetchTmpUsage,
  toApiError,
} from './lib/api';
import { useMediaProbe } from './lib/useMediaProbe';
import { navigate, routeHref, useRoute } from './lib/useRoute';
import { useTaskStream } from './lib/useTaskStream';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'ready'; info: PublicInfoData; warnings: Warning[] };

export default function App() {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const { media, probe, setSelected, setAllSelected } = useMediaProbe();
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set());
  const [queueError, setQueueError] = useState<ApiError | null>(null);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState<TmpCleanupData | null>(null);
  const [tmpUsage, setTmpUsage] = useState<TmpUsageData | null>(null);
  const stream = useTaskStream();
  const route = useRoute();

  const load = useCallback(async (signal?: AbortSignal) => {
    setState({ status: 'loading' });
    try {
      const result = await fetchInfo(signal);
      setState({ status: 'ready', info: result.info, warnings: result.warnings });
    } catch (error) {
      if (signal?.aborted) {
        return;
      }
      setState({ status: 'error', error: toApiError(error) });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // Offline is shown as a fixed red hairline plus frozen controls; nothing in
  // the layout moves, and no animation pretends work is still progressing.
  const offline = stream.status === 'offline';
  useEffect(() => {
    document.body.classList.toggle('offline', offline);
    return () => document.body.classList.remove('offline');
  }, [offline]);

  const { refresh: refreshTasks } = stream;

  const refreshTmp = useCallback(async (): Promise<void> => {
    try {
      setTmpUsage(await fetchTmpUsage());
    } catch {
      // The meter is optional context; failures keep it hidden.
    }
  }, []);

  useEffect(() => {
    if (route.name !== 'queue') {
      return;
    }
    void refreshTmp();
  }, [route.name, refreshTmp]);

  // Task events are the best signal that tmp changed; debounce to one fetch.
  // The task list is the trigger, not a value this effect reads.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional trigger on task events
  useEffect(() => {
    if (route.name !== 'queue') {
      return;
    }
    const timer = setTimeout(() => void refreshTmp(), 1200);
    return () => clearTimeout(timer);
  }, [stream.tasks, route.name, refreshTmp]);

  const cancel = useCallback(
    async (id: string): Promise<void> => {
      setCancelling((previous) => new Set(previous).add(id));
      setQueueError(null);
      try {
        await cancelTask(id);
        refreshTasks();
        void refreshTmp();
        toast.success('任务已取消');
      } catch (error) {
        const failure = toApiError(error);
        setQueueError(failure);
        toast.error(failure.message, { description: failure.hint });
      } finally {
        setCancelling((previous) => {
          const next = new Set(previous);
          next.delete(id);
          return next;
        });
      }
    },
    [refreshTasks, refreshTmp],
  );

  /** Batch cancel: one request per id, one aggregate result to the user. */
  const cancelMany = useCallback(
    async (ids: readonly string[]): Promise<void> => {
      if (ids.length === 0) {
        return;
      }
      setQueueError(null);
      setCancelling((previous) => new Set([...previous, ...ids]));
      try {
        const results = await Promise.allSettled(ids.map((id) => cancelTask(id)));
        const failures = results.filter(
          (result): result is PromiseRejectedResult => result.status === 'rejected',
        );
        refreshTasks();
        void refreshTmp();
        if (failures.length === 0) {
          toast.success(`已取消 ${ids.length} 个任务`);
        } else {
          const failure = toApiError(failures[0]?.reason);
          setQueueError(failure);
          toast.error(`${failures.length} 个任务取消失败`, { description: failure.message });
        }
      } finally {
        setCancelling((previous) => {
          const next = new Set(previous);
          for (const id of ids) {
            next.delete(id);
          }
          return next;
        });
      }
    },
    [refreshTasks, refreshTmp],
  );

  const cleanup = useCallback(
    async (mode: TmpCleanupMode): Promise<void> => {
      setCleaning(true);
      setQueueError(null);
      try {
        const data = await cleanupTmp(mode);
        setCleanupOpen(false);
        setCleanupNotice(data);
        toast.success(
          data.removed_files === 0
            ? '没有可清理的临时产物'
            : `已删除 ${data.removed_files} 个临时产物，释放 ${formatBytes(data.freed_bytes)}`,
        );
        refreshTasks();
        void refreshTmp();
      } catch (error) {
        const failure = toApiError(error);
        setQueueError(failure);
        toast.error(failure.message, { description: failure.hint });
      } finally {
        setCleaning(false);
      }
    },
    [refreshTasks, refreshTmp],
  );

  const info = state.status === 'ready' ? state.info : null;
  const ffmpegMissing =
    state.status === 'ready' &&
    (!state.info.ffmpeg.present ||
      state.warnings.some((warning) => warning.code === 'ffmpeg_missing'));
  // A stale browser bundle talks to a newer (or older) server and every strict
  // schema parse then fails; say so instead of a wall of contract errors.
  const buildMismatch =
    info !== null &&
    (info.params_contract !== PARAMS_CONTRACT || info.schema !== ENVELOPE_SCHEMA_VERSION);

  const running = stream.tasks.find((task) => task.status === 'running') ?? null;
  // The newest settled task explains the latest result; picking any failure
  // would resurface an old error right after a successful run.
  const settled = stream.tasks.reduce<TaskSummary | null>(
    (newest, task) =>
      task.status === 'failed' || task.status === 'done'
        ? newest === null || task.created_at > newest.created_at
          ? task
          : newest
        : newest,
    null,
  );
  const focusTask = running ?? settled;

  const mainRef = useRef<HTMLElement | null>(null);
  const lastRoute = useRef<string | null>(null);

  useEffect(() => {
    document.title =
      route.name === 'new'
        ? '新建任务 · FFBeacon'
        : route.name === 'task'
          ? `任务 ${route.taskId.slice(0, 8)} · FFBeacon`
          : route.name === 'compare'
            ? '试编码对照 · FFBeacon'
            : route.name === 'guide'
              ? 'FFmpeg 指南 · FFBeacon'
              : '任务 · FFBeacon';

    const key =
      route.name === 'task' || route.name === 'compare'
        ? `${route.name}:${route.taskId}`
        : route.name === 'guide'
          ? `guide:${route.section ?? ''}`
          : route.name;
    if (lastRoute.current === key) {
      return;
    }
    const first = lastRoute.current === null;
    lastRoute.current = key;
    if (!first) {
      mainRef.current?.focus({ preventScroll: true });
    }
  }, [route]);

  const goQueue = useCallback(() => navigate('/'), []);
  const goNew = useCallback(() => navigate('/new'), []);
  const openTask = useCallback((id: string) => {
    navigate(routeHref({ name: 'task', taskId: id }));
  }, []);
  const openCompare = useCallback((id: string) => {
    navigate(routeHref({ name: 'compare', taskId: id }));
  }, []);

  const streamLabel = offline
    ? '实时连接中断'
    : stream.status === 'live'
      ? '实时连接正常'
      : stream.status === 'polling'
        ? '轮询中'
        : '连接中';
  const streamDetail = stream.stale
    ? '状态核对中，内容可能不是最新'
    : offline
      ? '实时连接中断，正在重试'
      : stream.status === 'live'
        ? '任务状态实时推送'
        : stream.status === 'polling'
          ? '实时连接不可用，改为轮询'
          : '正在建立实时连接';

  return (
    <TooltipProvider delayDuration={250}>
      <div className="flex min-h-screen flex-col">
        <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur-md">
          <div className="wrap flex h-14 items-center gap-3">
            <button
              type="button"
              className="flex shrink-0 items-center gap-2.5 text-left"
              aria-label="回到任务"
              title="回到任务"
              onClick={goQueue}
            >
              <BrandMark live={running !== null} />
              <span className="text-body font-semibold tracking-tight">FFBeacon</span>
            </button>

            <div className="flex-1" />

            <div className="flex items-center gap-1.5">
              {route.name !== 'new' ? (
                <>
                  <Button
                    size="sm"
                    className="gap-1.5"
                    aria-label="新建任务"
                    disabled={offline}
                    onClick={goNew}
                  >
                    <Plus />
                    <span className="hidden sm:inline">新建任务</span>
                  </Button>
                  <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
                </>
              ) : null}
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className="grid h-8 w-6 place-items-center"
                    role="status"
                    aria-live="polite"
                    aria-label={`${streamLabel}。${streamDetail}`}
                  >
                    <Dot
                      tone={
                        offline
                          ? 'danger'
                          : stream.status === 'live'
                            ? 'ok'
                            : stream.status === 'polling'
                              ? 'warn'
                              : 'idle'
                      }
                    />
                  </span>
                </TooltipTrigger>
                <TooltipContent>{streamDetail}</TooltipContent>
              </Tooltip>
              {offline ? (
                <Button variant="outline" size="xs" onClick={stream.reconnect}>
                  重连
                </Button>
              ) : null}
              <ThemeToggle />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="设置"
                    onClick={() => setSettingsOpen(true)}
                  >
                    <Settings2 />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>设置</TooltipContent>
              </Tooltip>
            </div>
          </div>
          {running !== null ? (
            <div className="absolute inset-x-0 -bottom-px h-0.5 bg-muted" aria-hidden="true">
              <div
                className="h-full bg-brand transition-[width] duration-500"
                style={{ width: `${Math.round((running.progress ?? 0) * 100)}%` }}
              />
            </div>
          ) : null}
        </header>

        <main ref={mainRef} tabIndex={-1} className="wrap flex-1 py-5 outline-none lg:py-6">
          {state.status === 'error' ? (
            <ErrorPanel
              error={state.error}
              onRetry={() => {
                void load();
              }}
            />
          ) : (
            <>
              {buildMismatch && info !== null ? (
                <div className="mb-4">
                  <Alert variant="destructive">
                    <AlertTitle>界面与服务来自不同构建</AlertTitle>
                    <AlertDescription>
                      服务参数契约 v{info.params_contract} / 信封 v{info.schema}，界面期望 v
                      {PARAMS_CONTRACT} / v{ENVELOPE_SCHEMA_VERSION}。请重启 FFBeacon
                      后刷新页面，否则各 API 会持续报“不符合契约”。
                    </AlertDescription>
                    <AlertAction>
                      <Button variant="outline" size="xs" onClick={() => window.location.reload()}>
                        刷新页面
                      </Button>
                    </AlertAction>
                  </Alert>
                </div>
              ) : null}

              {ffmpegMissing ? (
                <div className="mb-4">
                  <MissingBanner
                    downloadUrl={info?.config.documents.ffmpeg_download ?? null}
                    onOpenSettings={() => setSettingsOpen(true)}
                  />
                </div>
              ) : null}

              {queueError !== null ? (
                <div className="mb-4">
                  <Alert variant="destructive">
                    <AlertTitle>{queueError.message}</AlertTitle>
                    <AlertDescription className="break-all">{queueError.hint}</AlertDescription>
                    <AlertAction>
                      <Button variant="ghost" size="xs" onClick={() => setQueueError(null)}>
                        关闭
                      </Button>
                    </AlertAction>
                  </Alert>
                </div>
              ) : null}

              {route.name === 'queue' ? (
                <div className="space-y-4">
                  <h1 className="sr-only">任务</h1>
                  <RunPanel
                    tasks={stream.tasks}
                    counts={info?.counts ?? null}
                    status={stream.status}
                    stale={stream.stale}
                    tmpUsage={tmpUsage}
                    onOpen={openTask}
                    onNew={goNew}
                    onCleanup={() => {
                      setQueueError(null);
                      setCleanupOpen(true);
                    }}
                  />

                  {cleanupNotice !== null ? (
                    <CleanupNotice
                      notice={cleanupNotice}
                      onDismiss={() => setCleanupNotice(null)}
                    />
                  ) : null}

                  <TaskQueue
                    offline={offline}
                    loading={stream.status === 'connecting'}
                    tasks={stream.tasks}
                    stale={stream.stale}
                    hasMore={stream.hasMore}
                    atLimit={stream.atLimit}
                    loadingMore={stream.loadingMore}
                    onLoadMore={stream.loadMore}
                    cancelling={cancelling}
                    cleaning={cleaning}
                    onOpen={openTask}
                    onCompare={openCompare}
                    onCancel={(id) => void cancel(id)}
                    onCancelMany={(ids) => void cancelMany(ids)}
                    onCleanup={() => {
                      setQueueError(null);
                      setCleanupOpen(true);
                    }}
                    onNew={goNew}
                  />

                  <LogPeek task={focusTask} onOpen={openTask} />
                </div>
              ) : null}

              {route.name === 'new' ? (
                <NewView
                  media={media}
                  onProbe={probe}
                  onSelect={setSelected}
                  onSelectAll={setAllSelected}
                  onCreated={refreshTasks}
                  onOpenSettings={() => setSettingsOpen(true)}
                />
              ) : null}

              {route.name === 'task' ? (
                <TaskDialog
                  key={route.taskId}
                  taskId={route.taskId}
                  offline={offline}
                  cancelling={cancelling.has(route.taskId)}
                  onClose={goQueue}
                  onCancel={(id) => void cancel(id)}
                  onOpen={openTask}
                  onCompare={openCompare}
                  onMutated={refreshTasks}
                />
              ) : null}

              {route.name === 'compare' ? (
                <ComparePage
                  key={route.taskId}
                  taskId={route.taskId}
                  onBack={() => openTask(route.taskId)}
                  onOpen={openTask}
                  onMutated={refreshTasks}
                />
              ) : null}

              {route.name === 'guide' ? (
                <GuidePage
                  section={route.section}
                  onBack={() => {
                    if (window.history.length > 1) {
                      window.history.back();
                    } else {
                      navigate('/');
                    }
                  }}
                />
              ) : null}
            </>
          )}
        </main>

        {cleanupOpen ? (
          <CleanupDialog
            cleaning={cleaning}
            error={queueError}
            onClose={() => setCleanupOpen(false)}
            onConfirm={(mode) => void cleanup(mode)}
          />
        ) : null}

        {settingsOpen ? (
          <SettingsDialog
            ffmpegMissing={ffmpegMissing}
            onFfmpegChanged={() => void load()}
            service={
              info === null
                ? null
                : {
                    version: info.version,
                    commit: info.commit,
                    pid: info.server.pid,
                    url: info.server.url,
                  }
            }
            onClose={() => setSettingsOpen(false)}
          />
        ) : null}
        <Toaster />
      </div>
    </TooltipProvider>
  );
}

function NewView({
  media,
  onProbe,
  onSelect,
  onSelectAll,
  onCreated,
  onOpenSettings,
}: {
  media: ReturnType<typeof useMediaProbe>['media'];
  onProbe: (path: string, refresh: boolean) => void;
  onSelect: (path: string, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
  onCreated: () => void;
  onOpenSettings: () => void;
}) {
  const total = media.status === 'ready' ? 1 : media.status === 'batch' ? media.items.length : 0;
  const ready =
    media.status === 'ready'
      ? 1
      : media.status === 'batch'
        ? media.items.filter((item) => item.probe.status === 'ready' && item.selected).length
        : 0;
  const sourceDone = ready > 0;
  const steps: Step[] = [
    {
      id: 'source',
      label: '选源',
      hint: total === 0 ? '未选择' : `已选 ${ready}/${total}`,
      state: sourceDone ? 'done' : 'active',
    },
    {
      id: 'params',
      label: '参数',
      hint: sourceDone ? '默认直通' : '选源后可用',
      state: sourceDone ? 'active' : 'todo',
    },
    {
      id: 'confirm',
      label: '确认',
      hint: '预览后入队',
      state: 'todo',
    },
  ];

  return (
    <div className="page-in space-y-4">
      <div className="min-w-0">
        <h1 className="text-page font-semibold tracking-tight">新建任务</h1>
        <p className="mt-1 text-body-sm text-muted-foreground">
          选一个源文件，核对 AI 建议与最终命令，确认后加入试编码队列。
        </p>
      </div>
      <StepRail steps={steps} />
      <SourcePanel
        media={media}
        onProbe={onProbe}
        onSelect={onSelect}
        onSelectAll={onSelectAll}
        onOpenSettings={onOpenSettings}
      />
      <TrialForm media={media} onCreated={onCreated} />
    </div>
  );
}

function BrandMark({ live }: { live: boolean }) {
  return (
    <span className="grid size-7 shrink-0 place-items-center rounded-lg border bg-card">
      <svg width="17" height="17" viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <circle cx="9" cy="9" r="1.7" fill="var(--brand)" />
        <circle cx="9" cy="9" r="4.4" stroke="var(--brand)" strokeOpacity="0.38" />
        <circle
          cx="9"
          cy="9"
          r="7.3"
          stroke="var(--brand)"
          strokeOpacity="0.24"
          className={live ? 'brand-live' : undefined}
        />
      </svg>
    </span>
  );
}

function CleanupNotice({ notice, onDismiss }: { notice: TmpCleanupData; onDismiss: () => void }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border bg-card px-4 py-3">
      <div className="min-w-0">
        <p className="text-body-sm font-medium">
          {notice.removed_files === 0
            ? '没有可清理的临时产物'
            : `已删除 ${notice.removed_files} 个临时产物，释放 ${formatBytes(notice.freed_bytes)}`}
        </p>
        <p className="mt-0.5 font-mono text-meta text-muted-foreground">
          临时目录 {formatBytes(notice.used_bytes)} / {formatBytes(notice.limit_bytes)}
        </p>
      </div>
      <Button variant="ghost" size="xs" onClick={onDismiss}>
        关闭
      </Button>
    </div>
  );
}

function MissingBanner({
  downloadUrl,
  onOpenSettings,
}: {
  downloadUrl: string | null;
  onOpenSettings: () => void;
}) {
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Dot tone="warn" />
          FFmpeg 不可用
        </span>
      }
      actions={
        <>
          <Button size="sm" onClick={onOpenSettings}>
            一键获取
          </Button>
          {downloadUrl ? (
            <Button variant="outline" size="sm" asChild>
              <a href={downloadUrl} target="_blank" rel="noreferrer" title="在新标签页打开下载页">
                前往下载
              </a>
            </Button>
          ) : (
            <Button variant="outline" size="sm" disabled title="管理员未配置下载地址">
              前往下载
            </Button>
          )}
          <Pill tone="warn">能力受限</Pill>
        </>
      }
    >
      <p className="max-w-[860px] text-body-sm leading-relaxed text-muted-foreground">
        在设置里“一键获取”会把官方构建下载到数据目录，校验 sha256 后原子替换，无需重启即可用；
        也可以自行解压，把 ffmpeg 与 ffprobe 放进可执行文件旁的
        <code className="mx-1 rounded border bg-muted px-1.5 py-0.5 font-mono text-meta">bin/</code>
        ，或在 config.json 中填写路径。补齐前探测与试编码都不可用。
      </p>
    </Panel>
  );
}

function ErrorPanel({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <Dot tone="danger" />
          无法读取服务状态
        </span>
      }
      actions={<Pill tone="danger">{error.code}</Pill>}
    >
      <p className="break-all text-body-sm">{error.message}</p>
      <p className="mt-1 break-all text-meta leading-relaxed text-muted-foreground">{error.hint}</p>
      <Button variant="outline" size="sm" className="mt-4" onClick={onRetry}>
        重试
      </Button>
    </Panel>
  );
}
