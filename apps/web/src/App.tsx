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
import { CleanupNotice, ErrorPanel, MissingBanner } from './components/app-feedback';
import { CleanupDialog } from './components/cleanup-dialog';
import { Dot } from './components/layout';
import { LogPeek } from './components/log-peek';
import { RunPanel } from './components/run-panel';
import { SettingsDialog } from './components/settings-dialog';
import { TaskDialog } from './components/task-dialog';
import { TaskQueue } from './components/task-queue';
import { ThemeToggle } from './components/theme-toggle';
import { useMediaProbe } from './hooks/useMediaProbe';
import { navigate, routeHref, useRoute } from './hooks/useRoute';
import { useSourceSelection } from './hooks/useSourceSelection';
import { useTaskStream } from './hooks/useTaskStream';
import {
  type ApiError,
  cancelTask,
  cleanupTmp,
  fetchInfo,
  fetchTmpUsage,
  toApiError,
} from './lib/api';
import { formatBytes } from './lib/format';
import { ComparePage } from './pages/compare-page';
import { GuidePage } from './pages/guide-page';
import { NewView } from './pages/new-page';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'ready'; info: PublicInfoData; warnings: Warning[] };

export default function App() {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const { media, probe } = useMediaProbe();
  const selection = useSourceSelection(media);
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

            <nav aria-label="主工作区" className="hidden items-center gap-1 sm:ml-2 sm:flex">
              <button
                type="button"
                aria-current={route.name === 'queue' ? 'page' : undefined}
                onClick={goQueue}
                className={`rounded-md px-2.5 py-1.5 text-meta font-medium transition-colors ${
                  route.name === 'queue'
                    ? 'bg-accent text-foreground'
                    : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                }`}
              >
                控制台
              </button>
              <button
                type="button"
                aria-current={route.name === 'new' ? 'page' : undefined}
                disabled={offline}
                onClick={goNew}
                className={`rounded-md px-2.5 py-1.5 text-meta font-medium transition-colors disabled:opacity-45 ${
                  route.name === 'new'
                    ? 'bg-accent text-foreground'
                    : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                }`}
              >
                新建与选源
              </button>
              <button
                type="button"
                aria-current={route.name === 'guide' ? 'page' : undefined}
                onClick={() => navigate('/guide')}
                className={`rounded-md px-2.5 py-1.5 text-meta font-medium transition-colors ${
                  route.name === 'guide'
                    ? 'bg-accent text-foreground'
                    : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                }`}
              >
                FFmpeg 指南
              </button>
            </nav>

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
                  selection={selection}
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
