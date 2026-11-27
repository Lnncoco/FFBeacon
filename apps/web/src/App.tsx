import type { PublicInfoData, TmpCleanupData, TmpCleanupMode, Warning } from '@ffbeacon/contract';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { CleanupDialog } from './components/cleanup-dialog';
import { formatBytes, SourcePanel } from './components/source-panel';
import { TaskDialog } from './components/task-dialog';
import { TaskQueue } from './components/task-queue';
import { TrialForm } from './components/trial-form';
import { Pill } from './components/ui';
import { type ApiError, cancelTask, cleanupTmp, fetchInfo, toApiError } from './lib/api';
import { useMediaProbe } from './lib/useMediaProbe';
import { useTaskStream } from './lib/useTaskStream';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'ready'; info: PublicInfoData; warnings: Warning[] };

export default function App() {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const { media, probe } = useMediaProbe();
  const [dialogId, setDialogId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set());
  const [queueError, setQueueError] = useState<ApiError | null>(null);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState<TmpCleanupData | null>(null);
  const stream = useTaskStream();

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

  const { refresh: refreshTasks } = stream;

  const cancel = useCallback(
    async (id: string): Promise<void> => {
      setCancelling((previous) => new Set(previous).add(id));
      setQueueError(null);
      try {
        await cancelTask(id);
        refreshTasks();
      } catch (error) {
        setQueueError(toApiError(error));
      } finally {
        setCancelling((previous) => {
          const next = new Set(previous);
          next.delete(id);
          return next;
        });
      }
    },
    [refreshTasks],
  );

  const cleanup = useCallback(
    async (mode: TmpCleanupMode): Promise<void> => {
      setCleaning(true);
      setQueueError(null);
      try {
        const data = await cleanupTmp(mode);
        setCleanupOpen(false);
        setCleanupNotice(data);
        refreshTasks();
      } catch (error) {
        setQueueError(toApiError(error));
      } finally {
        setCleaning(false);
      }
    },
    [refreshTasks],
  );

  const info = state.status === 'ready' ? state.info : null;
  const ffmpegMissing =
    state.status === 'ready' &&
    (!state.info.ffmpeg.present ||
      state.warnings.some((warning) => warning.code === 'ffmpeg_missing'));
  const ffmpegLabel =
    info?.ffmpeg.version === null || info?.ffmpeg.version === undefined
      ? 'ffmpeg'
      : `ffmpeg ${info.ffmpeg.version.split(' ')[0]}`;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 border-b border-[color:var(--line)] bg-[color:var(--header-bg)] backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-[1360px] flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-3 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-[color:var(--line)] bg-[color:var(--surface)] shadow-[0_1px_2px_rgba(31,35,40,0.06)]">
              <BrandMark />
            </span>
            <div className="min-w-0">
              <div className="flex items-baseline gap-2.5">
                <h1 className="text-[18px] leading-none font-semibold tracking-tight">试编码台</h1>
                <span className="text-[10.5px] font-semibold tracking-[0.1em] text-[var(--faint)] uppercase">
                  Trial Bench
                </span>
              </div>
              <p className="mt-1.5 truncate text-[12px] text-[var(--faint)]">
                本地 FFmpeg · 选文件或文件夹、比较参数、确认出片
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Pill
              tone={
                stream.status === 'live' ? 'live' : stream.status === 'polling' ? 'warn' : 'idle'
              }
            >
              {stream.status === 'live'
                ? '实时'
                : stream.status === 'polling'
                  ? '轮询中'
                  : '连接中'}
            </Pill>
            {state.status === 'ready' ? (
              <Pill tone={ffmpegMissing ? 'warn' : 'idle'}>
                {ffmpegMissing ? 'FFmpeg 不可用' : ffmpegLabel}
              </Pill>
            ) : (
              <Pill tone={state.status === 'error' ? 'danger' : 'idle'}>
                {state.status === 'error' ? '服务不可达' : '正在连接'}
              </Pill>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1360px] flex-1 px-5 py-6 sm:px-8">
        {state.status === 'error' ? (
          <ErrorPanel
            error={state.error}
            onRetry={() => {
              void load();
            }}
          />
        ) : null}

        {ffmpegMissing ? (
          <div className="mb-5">
            <MissingBanner downloadUrl={info?.config.documents.ffmpeg_download ?? null} />
          </div>
        ) : null}

        {state.status !== 'error' ? (
          <>
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1.55fr)_minmax(390px,1fr)]">
              <div className="min-w-0">
                <SourcePanel media={media} onProbe={probe} />
              </div>
              <div className="min-w-0">
                <TrialForm media={media} onCreated={refreshTasks} />
              </div>
            </div>

            <div className="mt-5 space-y-3">
              {queueError ? (
                <div className="flex items-start gap-3 rounded-xl border border-[color:rgba(207,34,46,0.25)] bg-[rgba(207,34,46,0.06)] px-4 py-3">
                  <span className="dot dot--danger mt-1.5" />
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-[var(--danger)]">
                      {queueError.message}
                    </p>
                    <p className="mt-0.5 break-all text-[12px] leading-relaxed text-[var(--muted-2)]">
                      {queueError.hint}
                    </p>
                  </div>
                </div>
              ) : null}
              {cleanupNotice ? (
                <CleanupNotice notice={cleanupNotice} onDismiss={() => setCleanupNotice(null)} />
              ) : null}
              <TaskQueue
                tasks={stream.tasks}
                status={stream.status}
                hasMore={stream.hasMore}
                atLimit={stream.atLimit}
                loadingMore={stream.loadingMore}
                onLoadMore={stream.loadMore}
                cancelling={cancelling}
                cleaning={cleaning}
                onOpen={setDialogId}
                onCancel={(id) => void cancel(id)}
                onCleanup={() => setCleanupOpen(true)}
              />
            </div>
          </>
        ) : null}
      </main>

      <footer className="border-t border-[color:var(--line)]">
        <div className="mx-auto flex w-full max-w-[1360px] flex-wrap items-center justify-between gap-2 px-5 py-4 text-[12px] text-[var(--faint)] sm:px-8">
          <span className="font-mono">
            {info ? `${info.version} · pid ${info.server.pid}` : 'FFBeacon'}
          </span>
          <span className="font-mono">
            {info ? info.server.url.replace(/^https?:\/\//, '') : '127.0.0.1'}
            <span className="ml-2 font-sans text-[var(--faint)]">仅监听回环地址</span>
          </span>
        </div>
      </footer>

      {dialogId !== null ? (
        <TaskDialog
          key={dialogId}
          taskId={dialogId}
          cancelling={cancelling.has(dialogId)}
          onClose={() => setDialogId(null)}
          onCancel={(id) => void cancel(id)}
          onOpen={setDialogId}
          onMutated={refreshTasks}
        />
      ) : null}

      {cleanupOpen ? (
        <CleanupDialog
          cleaning={cleaning}
          onClose={() => setCleanupOpen(false)}
          onConfirm={(mode) => void cleanup(mode)}
        />
      ) : null}
    </div>
  );
}

function CleanupNotice({ notice, onDismiss }: { notice: TmpCleanupData; onDismiss: () => void }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-xl border border-[color:var(--line)] bg-[color:var(--subtle)] px-4 py-3">
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-[var(--fg)]">
          {notice.removed_files === 0
            ? '没有可清理的临时产物'
            : `已删除 ${notice.removed_files} 个临时产物，释放 ${formatBytes(notice.freed_bytes)}`}
        </p>
        <p className="mt-0.5 font-mono text-[11.5px] text-[var(--muted-2)]">
          临时目录 {formatBytes(notice.used_bytes)} / {formatBytes(notice.limit_bytes)}
        </p>
      </div>
      <Button variant="ghost" size="xs" onClick={onDismiss}>
        关闭
      </Button>
    </div>
  );
}

function BrandMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <circle cx="11" cy="11" r="2.1" fill="var(--signal)" />
      <circle cx="11" cy="11" r="5.4" stroke="var(--signal-halo-strong)" />
      <circle cx="11" cy="11" r="9.2" stroke="var(--signal-halo)" />
      <path d="M11 11 17 4.8" stroke="var(--signal-text)" strokeWidth="1" strokeLinecap="round" />
    </svg>
  );
}

function MissingBanner({ downloadUrl }: { downloadUrl: string | null }) {
  return (
    <div className="panel flex flex-wrap items-start justify-between gap-4 px-5 py-4">
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <span className="dot dot--warn" />
          <h2 className="text-[14.5px] font-semibold">FFmpeg 不可用</h2>
        </div>
        <p className="mt-1.5 max-w-[760px] text-[12.5px] leading-relaxed text-[var(--muted-2)]">
          FFBeacon 不内置也不代下载。请从下载页获取对应平台的构建，解压后把 ffmpeg 与 ffprobe
          放进可执行文件旁的
          <code className="mx-1 rounded border border-[color:var(--line)] bg-[color:var(--subtle)] px-1.5 py-0.5 font-mono text-[12px]">
            bin/
          </code>
          ，或在 config.json 中填写路径。补齐前探测与试编码都不可用。
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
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
      </div>
    </div>
  );
}

function ErrorPanel({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <div className="panel p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="dot dot--danger" />
            <h2 className="text-[15px] font-semibold">无法读取服务状态</h2>
          </div>
          <p className="mt-2 break-all text-[13px] text-[var(--muted-2)]">{error.message}</p>
          <p className="mt-1 break-all text-[12px] leading-relaxed text-[var(--faint)]">
            {error.hint}
          </p>
        </div>
        <Pill tone="danger">{error.code}</Pill>
      </div>
      <Button variant="outline" size="sm" className="mt-5" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
}
