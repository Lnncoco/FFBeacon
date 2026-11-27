import type { TaskDetail, TaskStatus, TaskSummary } from '@ffbeacon/contract';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  type ApiError,
  confirmTask,
  createRender,
  fetchTask,
  fetchTaskLog,
  listTasksByGroup,
  rejectTask,
  taskFileUrl,
  taskThumbnailUrl,
  toApiError,
} from '../lib/api';
import { formatBytes } from './source-panel';
import { Field, Pill } from './ui';

interface TaskDialogProps {
  taskId: string;
  onClose: () => void;
  onCancel: (id: string) => void;
  onOpen: (id: string) => void;
  onMutated: () => void;
  cancelling: boolean;
}

const LOG_LIMIT_LINES = 2000;
const STATUS_SHORT: Record<TaskStatus, string> = {
  draft: '草稿',
  rejected: '驳回',
  queued: '排队',
  running: '运行',
  done: '完成',
  failed: '失败',
  canceled: '取消',
};
const REVIEW_PHASE = {
  idle: 'idle',
  confirming: 'confirming',
  rejecting: 'rejecting',
  deriving: 'deriving',
} as const;
type ReviewPhase = (typeof REVIEW_PHASE)[keyof typeof REVIEW_PHASE];

/** Detail inspector for one task: review drafts, compiled plan, argv, log. */
export function TaskDialog({
  taskId,
  onClose,
  onCancel,
  onOpen,
  onMutated,
  cancelling,
}: TaskDialogProps) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [error, setError] = useState<ApiError | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  /** The output path whose `<video>` failed; a new output gets a fresh try. */
  const [failedPreviewKey, setFailedPreviewKey] = useState<string | null>(null);
  const [outputPath, setOutputPath] = useState('');
  const [outputTouched, setOutputTouched] = useState(false);
  const [outputInvalid, setOutputInvalid] = useState(false);
  const [suggestedOutput, setSuggestedOutput] = useState<string | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const [note, setNote] = useState('');
  const [noteInvalid, setNoteInvalid] = useState(false);
  const [reviewPhase, setReviewPhase] = useState<ReviewPhase>('idle');
  const [reviewError, setReviewError] = useState<ApiError | null>(null);
  const [groupTasks, setGroupTasks] = useState<TaskSummary[]>([]);
  const cursorRef = useRef<string | null>(null);
  const logRef = useRef<HTMLPreElement | null>(null);
  const pinnedRef = useRef(true);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);

  // Open takes focus into the panel; close hands it back to the trigger row.
  // A full focus trap is deliberately not implemented (known gap).
  useEffect(() => {
    const previous = document.activeElement;
    panelRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && document.contains(previous)) {
        previous.focus();
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== undefined) {
        window.clearTimeout(copyTimer.current);
      }
    };
  }, []);

  // Until the reviewer edits it, the draft's current target keeps the field.
  useEffect(() => {
    if (
      !outputTouched &&
      detail !== null &&
      detail.summary.kind === 'render' &&
      detail.summary.status === 'draft'
    ) {
      setOutputPath(detail.output_path ?? '');
      setOverwrite(detail.overwrite);
    }
  }, [detail, outputTouched]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    cursorRef.current = null;
    setLines([]);
    setDetail(null);
    setError(null);

    const tick = async (): Promise<void> => {
      try {
        const next = await fetchTask(taskId);
        const log = await fetchTaskLog(
          taskId,
          cursorRef.current === null ? { tail: 200 } : { cursor: cursorRef.current },
        );
        if (stopped) {
          return;
        }
        cursorRef.current = log.cursor;
        setDetail(next);
        setError(null);
        if (log.lines.length > 0) {
          setLines((previous) => [...previous, ...log.lines].slice(-LOG_LIMIT_LINES));
        }
        if (!next.summary.terminal || !log.eof) {
          timer = setTimeout(tick, next.summary.status === 'running' ? 1000 : 2500);
        }
      } catch (cause) {
        if (!stopped) {
          setError(toApiError(cause));
          timer = setTimeout(tick, 3000);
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
  }, [taskId]);

  useEffect(() => {
    if (lines.length === 0) {
      return;
    }
    const element = logRef.current;
    if (element && pinnedRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [lines]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Comparison rows are one snapshot per group; the live row below is merged
  // from `detail`, and opening another row remounts the dialog.
  const groupId = detail?.summary.group_id ?? null;
  useEffect(() => {
    setGroupTasks([]);
    if (groupId === null) {
      return;
    }
    let stopped = false;
    void listTasksByGroup(groupId)
      .then((page) => {
        if (!stopped) {
          setGroupTasks(page.tasks);
        }
      })
      .catch(() => {
        // Comparison is best-effort; the rest of the dialog still works.
      });
    return () => {
      stopped = true;
    };
  }, [groupId]);

  const summary = detail?.summary ?? null;
  const isRenderDraft = summary?.kind === 'render' && summary.status === 'draft';
  const isDoneTrial = summary?.kind === 'trial' && summary.status === 'done';
  const metrics = detail?.metrics ?? null;
  const metricNote = metrics === null ? null : metricsNote(metrics);
  const comparisonRows =
    summary?.kind === 'trial'
      ? groupTasks.map((row) => (row.id === summary.id ? summary : row))
      : [];
  const reviewing = reviewPhase !== 'idle';
  const cancellable =
    summary !== null && (summary.status === 'queued' || summary.status === 'running');
  const showArtifact =
    summary !== null && summary.status === 'done' && detail?.output_path !== null;
  const artifactKey = detail?.output_path ?? '';
  const previewFailed = artifactKey !== '' && failedPreviewKey === artifactKey;

  const copyArgv = async (text: string): Promise<void> => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = false;
    }
    setCopyState(ok ? 'copied' : 'failed');
    if (copyTimer.current !== undefined) {
      window.clearTimeout(copyTimer.current);
    }
    copyTimer.current = window.setTimeout(() => setCopyState('idle'), 1500);
  };

  /** Applies a review mutation's result without resetting the merged log. */
  const reloadDetail = async (): Promise<void> => {
    try {
      const next = await fetchTask(taskId);
      setDetail(next);
      setError(null);
    } catch (cause) {
      setReviewError(toApiError(cause));
    }
  };

  const confirmDraft = async (): Promise<void> => {
    if (detail === null || reviewing) {
      return;
    }
    const target = outputPath.trim();
    if (target === '') {
      setOutputInvalid(true);
      return;
    }
    setOutputInvalid(false);
    setSuggestedOutput(null);
    setReviewPhase('confirming');
    setReviewError(null);
    try {
      await confirmTask(taskId, {
        params_hash: detail.params_hash ?? '',
        params_contract: detail.params_contract ?? 0,
        output: target,
        overwrite,
      });
      await reloadDetail();
      onMutated();
    } catch (cause) {
      const failure = toApiError(cause);
      setReviewError(failure);
      const suggestion = failure.details.suggested_output;
      setSuggestedOutput(typeof suggestion === 'string' ? suggestion : null);
      setOutputInvalid(
        failure.code === 'output_exists' ||
          failure.code === 'output_is_input' ||
          failure.code === 'output_not_writable' ||
          failure.code === 'parameter_invalid',
      );
    } finally {
      setReviewPhase('idle');
    }
  };

  const rejectDraft = async (): Promise<void> => {
    if (reviewing) {
      return;
    }
    const text = note.trim();
    if (text === '') {
      setNoteInvalid(true);
      return;
    }
    setNoteInvalid(false);
    setReviewPhase('rejecting');
    setReviewError(null);
    try {
      await rejectTask(taskId, { note: text });
      await reloadDetail();
      onMutated();
    } catch (cause) {
      setReviewError(toApiError(cause));
    } finally {
      setReviewPhase('idle');
    }
  };

  const deriveRender = async (): Promise<void> => {
    if (reviewing) {
      return;
    }
    setReviewPhase('deriving');
    setReviewError(null);
    try {
      const created = await createRender({ from_trial: taskId, created_by: 'user' });
      onMutated();
      onOpen(created.id);
    } catch (cause) {
      setReviewError(toApiError(cause));
    } finally {
      setReviewPhase('idle');
    }
  };

  return (
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        aria-label="关闭任务详情"
        className="fade-in absolute inset-0 cursor-default bg-[rgba(31,35,40,0.4)] backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`任务 ${taskId}`}
        tabIndex={-1}
        className="drawer-in absolute top-0 right-0 flex h-full w-[min(560px,100vw)] flex-col border-l border-[color:var(--line-strong)] bg-[var(--surface)] shadow-[-24px_0_60px_-30px_rgba(31,35,40,0.35)] outline-none"
      >
        <header className="flex items-start justify-between gap-3 border-b border-[color:var(--line)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className="micro">TASK · {summary?.kind?.toUpperCase() ?? '—'}</span>
              {summary ? <StatusPill status={summary.status} /> : null}
            </div>
            <h2 className="mt-1.5 truncate text-[16px] font-semibold tracking-tight">
              {summary?.source_name ?? taskId}
            </h2>
            <p className="mt-0.5 truncate font-mono text-[11.5px] text-[var(--faint)]">{taskId}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {cancellable ? (
              <Button
                variant="destructive"
                size="xs"
                disabled={cancelling}
                onClick={() => onCancel(taskId)}
              >
                {cancelling ? '取消中…' : '取消任务'}
              </Button>
            ) : null}
            <Button variant="ghost" size="icon-sm" aria-label="关闭任务详情" onClick={onClose}>
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <path
                  d="M3 3l8 8M11 3l-8 8"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
              </svg>
            </Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {error ? (
            <div className="rounded-xl border border-[color:rgba(207,34,46,0.25)] bg-[rgba(207,34,46,0.06)] px-4 py-3">
              <p className="text-[13px] font-medium text-[var(--danger)]">{error.message}</p>
              <p className="mt-1 break-all text-[12px] leading-relaxed text-[var(--muted-2)]">
                {error.hint}
              </p>
            </div>
          ) : null}

          {detail ? (
            <>
              {isRenderDraft ? (
                <Section title="交付确认">
                  <p className="mb-3 text-[12.5px] leading-relaxed text-[var(--muted-2)]">
                    确认后这个草稿会进入渲染队列并写入下面的路径；驳回会结束草稿并把原因记给创建者。
                  </p>
                  <label className="block">
                    <span className="micro">输出路径</span>
                    <input
                      className="input-field mt-1.5 w-full font-mono text-[12.5px]"
                      value={outputPath}
                      aria-invalid={outputInvalid}
                      spellCheck={false}
                      onChange={(event) => {
                        setOutputTouched(true);
                        setOutputPath(event.target.value);
                        setOutputInvalid(false);
                        setSuggestedOutput(null);
                      }}
                    />
                  </label>
                  {suggestedOutput ? (
                    <button
                      type="button"
                      className="mt-1.5 block max-w-full truncate text-left font-mono text-[11.5px] text-[var(--muted-2)] underline underline-offset-2 hover:text-[var(--fg)]"
                      title={suggestedOutput}
                      onClick={() => {
                        setOutputTouched(true);
                        setOutputPath(suggestedOutput);
                        setOutputInvalid(false);
                        setSuggestedOutput(null);
                      }}
                    >
                      改用建议路径 {suggestedOutput}
                    </button>
                  ) : null}
                  <label className="mt-3 flex items-center gap-2 text-[12.5px] text-[var(--muted-2)]">
                    <input
                      type="checkbox"
                      checked={overwrite}
                      onChange={(event) => setOverwrite(event.target.checked)}
                    />
                    允许覆盖已存在的同名文件
                  </label>
                  <p className="mt-2 font-mono text-[11.5px] text-[var(--faint)]">
                    参数 {detail.params_hash?.slice(0, 16) ?? '—'} · 契约 v
                    {detail.params_contract ?? '—'}
                  </p>
                  <label className="mt-4 block">
                    <span className="micro">驳回原因</span>
                    <input
                      className="input-field mt-1.5 w-full text-[12.5px]"
                      value={note}
                      placeholder="仅驳回时填写"
                      aria-invalid={noteInvalid}
                      onChange={(event) => {
                        setNote(event.target.value);
                        setNoteInvalid(false);
                      }}
                    />
                  </label>
                  {reviewError ? <ReviewError error={reviewError} /> : null}
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <Button size="sm" disabled={reviewing} onClick={() => void confirmDraft()}>
                      {reviewPhase === 'confirming' ? '确认中…' : '确认并渲染'}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={reviewing}
                      onClick={() => void rejectDraft()}
                    >
                      {reviewPhase === 'rejecting' ? '驳回中…' : '驳回草稿'}
                    </Button>
                  </div>
                </Section>
              ) : null}

              <Section title="任务">
                <dl>
                  <Field label="源文件" value={detail.source_path ?? '—'} />
                  {isRenderDraft ? null : <Field label="产物" value={detail.output_path ?? '—'} />}
                  {detail.derived_from_task_id ? (
                    <Field label="来源 trial" value={detail.derived_from_task_id} tone="muted" />
                  ) : null}
                  <Field label="创建者" value={detail.summary.created_by} />
                  <Field label="创建时间" value={formatTime(detail.summary.created_at)} />
                  <Field label="结束时间" value={formatTime(detail.summary.finished_at)} />
                  {detail.review.confirmed_at ? (
                    <Field label="确认时间" value={formatTime(detail.review.confirmed_at)} />
                  ) : null}
                  {detail.review.note ? (
                    <Field label="驳回原因" value={detail.review.note} mono={false} />
                  ) : null}
                  <Field
                    label="参数哈希"
                    value={detail.params_hash?.slice(0, 16) ?? '—'}
                    tone="muted"
                  />
                  {detail.summary.output_bytes !== null ? (
                    <Field label="产物大小" value={formatBytes(detail.summary.output_bytes)} />
                  ) : null}
                </dl>
              </Section>

              {isDoneTrial ? (
                <Section title="画质指标">
                  {metrics === null ? (
                    <p className="text-[12px] leading-relaxed text-[var(--muted-2)]">
                      这个任务完成时没有记录画质指标；请结合产物体积和画面判断。
                    </p>
                  ) : (
                    <>
                      <dl>
                        <Field
                          label="SSIM"
                          value={metrics.ssim === null ? '不可比' : metrics.ssim.toFixed(4)}
                        />
                        <Field
                          label="PSNR"
                          value={metrics.psnr === null ? '不可比' : `${metrics.psnr.toFixed(2)} dB`}
                        />
                        {metrics.bitrate_kbps === null ? null : (
                          <Field
                            label="平均码率"
                            value={`${Math.round(metrics.bitrate_kbps)} kbps`}
                          />
                        )}
                        <Field
                          label="测量时间"
                          value={formatTime(metrics.measured_at)}
                          tone="muted"
                        />
                      </dl>
                      {metricNote === null ? null : (
                        <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--faint)]">
                          {metricNote}
                        </p>
                      )}
                    </>
                  )}
                </Section>
              ) : null}

              {comparisonRows.length > 1 ? (
                <Section title="同组对比">
                  <p className="mb-2 text-[11.5px] leading-relaxed text-[var(--faint)]">
                    同一次试编码创建的任务，按创建时间排列；点行切换到该任务。
                  </p>
                  <div className="overflow-hidden rounded-xl border border-[color:var(--line)]">
                    <div className="flex items-center gap-3 border-b border-[color:var(--line)] bg-[rgba(31,35,40,0.02)] px-3 py-1.5 text-[11px] text-[var(--faint)]">
                      <span className="min-w-0 flex-1">任务</span>
                      <span className="w-[64px] shrink-0 text-right">SSIM</span>
                      <span className="w-[76px] shrink-0 text-right">体积</span>
                      <span className="w-[44px] shrink-0 text-right">状态</span>
                    </div>
                    <ul className="divide-y divide-[color:var(--line)]">
                      {comparisonRows.map((row) => (
                        <li key={row.id}>
                          <button
                            type="button"
                            title={`${row.kind} · ${row.id}`}
                            onClick={() => onOpen(row.id)}
                            className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-[rgba(31,35,40,0.025)] ${
                              row.id === taskId ? 'bg-[rgba(31,35,40,0.03)]' : ''
                            }`}
                          >
                            <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[var(--muted-2)]">
                              {row.id}
                              {row.id === taskId ? (
                                <span className="ml-1.5 text-[10px] text-[var(--faint)]">当前</span>
                              ) : null}
                            </span>
                            <span
                              className={`w-[64px] shrink-0 text-right font-mono text-[12px] ${
                                row.ssim === null ? 'text-[var(--faint)]' : 'text-[var(--fg)]'
                              }`}
                            >
                              {row.ssim === null ? '—' : row.ssim.toFixed(3)}
                            </span>
                            <span className="w-[76px] shrink-0 text-right font-mono text-[12px] text-[var(--muted-2)]">
                              {row.output_bytes === null ? '—' : formatBytes(row.output_bytes)}
                            </span>
                            <span className="w-[44px] shrink-0 text-right text-[11.5px] text-[var(--faint)]">
                              {STATUS_SHORT[row.status]}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {groupTasks.length >= 50 ? (
                    <p className="mt-1.5 text-[11px] text-[var(--faint)]">仅显示前 50 个任务。</p>
                  ) : null}
                </Section>
              ) : null}

              {showArtifact ? (
                <Section title="产物预览">
                  {previewFailed ? (
                    <p className="text-[11px] text-[var(--faint)]">产物已清理或不可用</p>
                  ) : (
                    <>
                      <div className="overflow-hidden rounded-xl border border-[color:var(--line)] bg-[#0f1216]">
                        {/* biome-ignore lint/a11y/useMediaCaption: local trial artifact has no caption track */}
                        <video
                          key={taskId}
                          className="block max-h-[300px] w-full object-contain"
                          controls
                          preload="metadata"
                          poster={taskThumbnailUrl(taskId)}
                          src={taskFileUrl(taskId)}
                          onError={() => setFailedPreviewKey(artifactKey)}
                        />
                      </div>
                      <a
                        href={taskFileUrl(taskId)}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 inline-block text-[12px] text-[var(--muted-2)] underline-offset-2 hover:text-[var(--fg)] hover:underline"
                      >
                        新标签打开
                      </a>
                    </>
                  )}
                </Section>
              ) : null}

              {isDoneTrial ? (
                <Section title="交付">
                  <p className="mb-3 text-[12.5px] leading-relaxed text-[var(--muted-2)]">
                    用这个 trial 的参数生成交付草稿：先在草稿里确认输出路径，确认后才会真正渲染。
                  </p>
                  {reviewError ? <ReviewError error={reviewError} /> : null}
                  <Button
                    size="sm"
                    className="mt-3"
                    disabled={reviewing}
                    onClick={() => void deriveRender()}
                  >
                    {reviewPhase === 'deriving' ? '创建中…' : '用这个 trial 创建交付'}
                  </Button>
                </Section>
              ) : null}

              {detail.compiled ? (
                <Section title="编译结果">
                  <dl>
                    <Field label="编码器" value={detail.compiled.encoder ?? '—'} />
                    <Field
                      label="质量参数"
                      value={
                        detail.compiled.quality_option === null
                          ? '—'
                          : `${detail.compiled.quality_option} ${detail.compiled.quality_value}`
                      }
                    />
                    <Field
                      label="速度参数"
                      value={
                        detail.compiled.speed_option === null
                          ? '—'
                          : `${detail.compiled.speed_option} ${detail.compiled.speed_value}`
                      }
                    />
                    <Field
                      label="滤镜"
                      value={
                        detail.compiled.filters.length === 0
                          ? '无'
                          : detail.compiled.filters.join(' ')
                      }
                    />
                    <Field
                      label="编译器版本"
                      value={String(detail.compiled.compiler_version ?? '—')}
                      tone="muted"
                    />
                  </dl>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="micro">ARGV</span>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => void copyArgv(detail.argv.join(' '))}
                    >
                      {copyState === 'copied'
                        ? '已复制'
                        : copyState === 'failed'
                          ? '复制失败'
                          : '复制命令'}
                    </Button>
                  </div>
                  <pre className="terminal mt-1.5 max-h-44 overflow-auto px-3 py-2.5 break-all whitespace-pre-wrap">
                    {detail.argv.join(' ')}
                  </pre>
                </Section>
              ) : null}

              {detail.error ? (
                <Section title="错误">
                  <div className="rounded-xl border border-[color:rgba(207,34,46,0.25)] bg-[rgba(207,34,46,0.06)] px-4 py-3">
                    <p className="font-mono text-[12.5px] font-medium text-[var(--danger)]">
                      {detail.error.code} · {detail.error.message}
                    </p>
                    <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted-2)]">
                      {detail.error.hint}
                    </p>
                    {detail.error.details.stderr_tail ? (
                      <pre className="terminal mt-2 max-h-36 overflow-auto px-2.5 py-2 break-all whitespace-pre-wrap">
                        {String(detail.error.details.stderr_tail)}
                      </pre>
                    ) : null}
                  </div>
                </Section>
              ) : null}

              {detail.warnings.length > 0 ? (
                <Section title="提示">
                  <ul className="space-y-1.5">
                    {detail.warnings.map((warning) => (
                      <li
                        key={`${warning.code}:${warning.message}`}
                        className="flex items-start gap-2.5 text-[12.5px] leading-relaxed text-[var(--muted-2)]"
                      >
                        <span className="dot dot--warn mt-1.5" />
                        <span className="min-w-0 break-all">{warning.message}</span>
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}

              <Section title="日志">
                <pre
                  ref={logRef}
                  onScroll={(event) => {
                    const element = event.currentTarget;
                    pinnedRef.current =
                      element.scrollTop + element.clientHeight >= element.scrollHeight - 16;
                  }}
                  className="terminal h-56 overflow-auto px-3 py-2.5 whitespace-pre-wrap"
                >
                  {lines.length === 0 ? '（暂无输出）' : lines.join('\n')}
                </pre>
              </Section>
            </>
          ) : (
            <div className="space-y-3">
              <div className="h-3.5 w-2/5 animate-pulse rounded bg-[rgba(31,35,40,0.06)]" />
              <div className="h-3 w-4/5 animate-pulse rounded bg-[rgba(31,35,40,0.06)]" />
              <div className="h-3 w-3/5 animate-pulse rounded bg-[rgba(31,35,40,0.06)]" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2.5 flex items-center gap-2 text-[12.5px] font-medium text-[var(--muted-2)]">
        <span className="h-px w-3 bg-[color:var(--line-strong)]" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function StatusPill({ status }: { status: TaskDetail['summary']['status'] }) {
  switch (status) {
    case 'done':
      return <Pill tone="ok">完成</Pill>;
    case 'failed':
      return <Pill tone="danger">失败</Pill>;
    case 'running':
      return <Pill tone="live">运行中</Pill>;
    case 'queued':
      return <Pill tone="idle">排队中</Pill>;
    case 'canceled':
      return <Pill tone="idle">已取消</Pill>;
    case 'rejected':
      return <Pill tone="warn">已驳回</Pill>;
    default:
      return <Pill tone="idle">草稿</Pill>;
  }
}

function ReviewError({ error }: { error: ApiError }) {
  return (
    <div className="mt-3 rounded-lg border border-[color:rgba(207,34,46,0.25)] bg-[rgba(207,34,46,0.06)] px-3 py-2.5">
      <p className="text-[12.5px] font-medium text-[var(--danger)]">{error.message}</p>
      <p className="mt-0.5 break-all text-[11.5px] leading-relaxed text-[var(--muted-2)]">
        {error.hint}
      </p>
    </div>
  );
}

function metricsNote(metrics: NonNullable<TaskDetail['metrics']>): string | null {
  if (metrics.ssim !== null || metrics.psnr !== null) {
    return null;
  }
  switch (metrics.reference.reason) {
    case 'measure_timeout':
      return '指标测量超时，未得到 SSIM/PSNR；请结合体积和画面判断。';
    case 'measure_spawn_failed':
      return '指标测量未能启动，未得到 SSIM/PSNR；请结合体积和画面判断。';
    case 'no_metrics':
      return '测量命令没有输出可解析的指标；请结合体积和画面判断。';
    case 'source_missing':
      return '源文件已不可用，无法生成参考画面；请结合体积和画面判断。';
    default:
      return '参考画面与产物的几何或像素格式不一致，未得到 SSIM/PSNR；请结合体积和画面判断。';
  }
}

function formatTime(iso: string | null): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}
