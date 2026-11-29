import type {
  TaskBuild,
  TaskDetail,
  TaskStatus,
  TaskSummary,
  VerifyCheck,
  VerifyData,
} from '@ffbeacon/contract';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  type ApiError,
  confirmTask,
  createRender,
  fetchTask,
  fetchTaskLog,
  listTasksByGroup,
  pinTask,
  rejectTask,
  taskFileUrl,
  taskThumbnailUrl,
  toApiError,
  verifyTask,
} from '../lib/api';
import { filterKeyLines } from '../lib/taskLog';
import { isFinishingPhase, phaseLabel } from '../lib/taskPhase';
import { Dot, Field, Panel, Pill } from './layout';
import { formatBytes } from './source-panel';

interface TaskDialogProps {
  taskId: string;
  offline: boolean;
  onClose: () => void;
  onCancel: (id: string) => void;
  onOpen: (id: string) => void;
  onMutated: () => void;
  onCompare: (id: string) => void;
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
  offline,
  onClose,
  onCancel,
  onOpen,
  onMutated,
  onCompare,
  cancelling,
}: TaskDialogProps) {
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [logMode, setLogMode] = useState<'key' | 'all'>('key');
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
  const [verify, setVerify] = useState<VerifyData | null>(null);
  const [verifyError, setVerifyError] = useState<ApiError | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const cursorRef = useRef<string | null>(null);
  const logRef = useRef<HTMLPreElement | null>(null);
  const pinnedRef = useRef(true);
  const copyTimer = useRef<number | undefined>(undefined);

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
          const failure = toApiError(cause);
          setError(failure);
          // A missing task will never come back; stop polling instead of
          // spinning on a permanent 404.
          if (failure.code !== 'task_not_found') {
            timer = setTimeout(tick, 3000);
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
  }, [taskId]);

  const visibleLines = useMemo(
    () => (logMode === 'key' ? filterKeyLines(lines) : lines),
    [lines, logMode],
  );

  useEffect(() => {
    if (visibleLines.length === 0) {
      return;
    }
    const element = logRef.current;
    if (element && pinnedRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [visibleLines]);

  // Page-level detail view: Escape would discard typed review input, so the
  // route is left through the explicit 返回 actions only.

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
          // The API window is ordered by seq, which moves when a row updates;
          // the group list follows creation order so refresh never reorders it.
          setGroupTasks(
            [...page.tasks].sort(
              (left, right) =>
                left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id),
            ),
          );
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
  const groupTrials = comparisonRows.filter((row) => row.kind === 'trial');
  const canCompare = groupTrials.length >= 2;
  const reviewing = reviewPhase !== 'idle';
  const cancellable =
    summary !== null && (summary.status === 'queued' || summary.status === 'running');
  const showArtifact =
    summary !== null && summary.status === 'done' && detail?.output_path !== null;
  const artifactKey = detail?.output_path ?? '';
  const previewFailed = artifactKey !== '' && failedPreviewKey === artifactKey;
  const verifyCounts =
    verify === null
      ? null
      : {
          fail: verify.checks.filter((check) => check.severity === 'fail').length,
          warn: verify.checks.filter((check) => check.severity === 'warn').length,
          untested: verify.checks.filter((check) => check.severity === 'not_applicable').length,
        };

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

  const runVerify = async (): Promise<void> => {
    if (verifying) {
      return;
    }
    setVerifying(true);
    setVerifyError(null);
    try {
      const result = await verifyTask(taskId);
      setVerify(result);
      const untested = result.checks.filter((check) => check.severity === 'not_applicable').length;
      toast.success(
        !result.passed
          ? '校验完成，有未通过项'
          : untested > 0
            ? `校验通过，${untested} 项未测`
            : '校验通过',
      );
    } catch (cause) {
      setVerifyError(toApiError(cause));
    } finally {
      setVerifying(false);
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

  /** Manual pin toggle (spec §6.5): a pinned artifact survives retention sweeps. */
  const togglePin = async (): Promise<void> => {
    if (summary === null || pinBusy) {
      return;
    }
    setPinBusy(true);
    try {
      await pinTask(taskId, !summary.pinned);
      await reloadDetail();
      onMutated();
      toast.success(summary.pinned ? '已取消固定' : '已固定产物，清理时保留');
    } catch (cause) {
      const failure = toApiError(cause);
      toast.error(`${failure.message} ${failure.hint}`);
    } finally {
      setPinBusy(false);
    }
  };

  return (
    <div className="page-in">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <button
            type="button"
            className="mb-2 inline-flex items-center gap-1.5 text-meta text-muted-foreground transition-colors hover:text-foreground"
            onClick={onClose}
          >
            ← 返回任务
          </button>
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h1 className="truncate text-page font-semibold tracking-tight">
              {summary?.source_name ?? taskId}
            </h1>
            {summary ? <StatusPill status={summary.status} phase={summary.phase} /> : null}
          </div>
          <p className="mt-0.5 truncate font-mono text-meta text-muted-foreground">
            {taskId}
            {summary === null ? '' : ` · ${summary.kind === 'trial' ? '试编码' : '交付渲染'}`}
            {summary?.params_label ? ` · ${summary.params_label}` : ''}
          </p>
        </div>
        {cancellable || isDoneTrial ? (
          <div className="flex shrink-0 items-center gap-2">
            {isDoneTrial ? (
              <Button
                variant="outline"
                size="sm"
                disabled={pinBusy || offline}
                title={
                  summary?.pinned
                    ? '取消固定；恢复参与临时产物清理'
                    : '固定后这个产物不会被临时清理删除'
                }
                onClick={() => void togglePin()}
              >
                {summary?.pinned ? '取消固定' : '固定产物'}
              </Button>
            ) : null}
            {cancellable ? (
              <Button
                variant="destructive"
                size="sm"
                disabled={cancelling || offline}
                onClick={() => onCancel(taskId)}
              >
                {cancelling ? '取消中…' : '取消任务'}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="grid items-start gap-4 pb-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-4">
          {error ? (
            <Alert
              variant="destructive"
              className="border-destructive/30 bg-destructive/10 text-destructive"
            >
              <AlertTitle>{error.message}</AlertTitle>
              <AlertDescription className="break-all text-muted-foreground">
                {error.hint}
              </AlertDescription>
            </Alert>
          ) : null}

          {detail ? (
            <>
              {isRenderDraft ? (
                <Panel
                  title="交付确认"
                  description="确认后进入渲染队列并写入下面的路径；驳回会结束草稿并记录原因。"
                >
                  <div className="space-y-1.5">
                    <Label htmlFor="review-output" className="text-meta text-muted-foreground">
                      输出路径
                    </Label>
                    <Input
                      id="review-output"
                      className="font-mono text-body-sm"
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
                  </div>
                  {suggestedOutput ? (
                    <button
                      type="button"
                      className="mt-1.5 block max-w-full truncate text-left font-mono text-meta text-muted-foreground underline underline-offset-2 hover:text-foreground"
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
                  <div className="mt-3 flex items-center gap-2.5">
                    <Switch
                      id="review-overwrite"
                      checked={overwrite}
                      onCheckedChange={setOverwrite}
                      disabled={reviewing || offline}
                    />
                    <Label
                      htmlFor="review-overwrite"
                      className="text-body-sm font-normal text-muted-foreground"
                    >
                      允许覆盖已存在的同名文件
                    </Label>
                  </div>
                  <p className="mt-2 font-mono text-meta text-muted-foreground">
                    参数 {detail.params_hash?.slice(0, 16) ?? '—'} · 契约 v
                    {detail.params_contract ?? '—'}
                  </p>
                  <div className="mt-4 space-y-1.5">
                    <Label htmlFor="review-note" className="text-meta text-muted-foreground">
                      驳回原因
                    </Label>
                    <Input
                      id="review-note"
                      className="text-body-sm"
                      value={note}
                      placeholder="仅驳回时填写"
                      aria-invalid={noteInvalid}
                      onChange={(event) => {
                        setNote(event.target.value);
                        setNoteInvalid(false);
                      }}
                    />
                  </div>
                  {reviewError ? <ReviewError error={reviewError} /> : null}
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      disabled={reviewing || offline}
                      onClick={() => void confirmDraft()}
                    >
                      {reviewPhase === 'confirming' ? '确认中…' : '确认并渲染'}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={reviewing || offline}
                      onClick={() => void rejectDraft()}
                    >
                      {reviewPhase === 'rejecting' ? '驳回中…' : '驳回草稿'}
                    </Button>
                  </div>
                </Panel>
              ) : null}

              <Panel title="任务">
                <dl>
                  {detail.summary.status === 'running' && detail.summary.phase !== null ? (
                    <Field
                      label="阶段"
                      value={phaseLabel(detail.summary.phase) ?? detail.summary.phase}
                      mono={false}
                    />
                  ) : null}
                  <Field label="源文件" value={detail.source_path ?? '—'} />
                  {isRenderDraft ? null : <Field label="产物" value={detail.output_path ?? '—'} />}
                  {detail.derived_from_task_id ? (
                    <Field label="来源 trial" value={detail.derived_from_task_id} tone="muted" />
                  ) : null}
                  <Field label="创建者" value={detail.summary.created_by} />
                  <Field label="创建时间" value={formatTime(detail.summary.created_at)} />
                  <Field label="结束时间" value={formatTime(detail.summary.finished_at)} />
                  {detail.build.created || detail.build.runner ? (
                    <div className="border-b py-2 last:border-0">
                      <details className="group">
                        <summary className="cursor-pointer list-none text-meta text-muted-foreground select-none hover:text-foreground">
                          <span className="group-open:hidden">构建信息（编译 / 执行）</span>
                          <span className="hidden group-open:inline">收起构建信息</span>
                        </summary>
                        <div className="mt-1">
                          {detail.build.created ? (
                            <Field
                              label="编译构建"
                              value={formatBuild(detail.build.created)}
                              tone="muted"
                            />
                          ) : null}
                          {detail.build.runner ? (
                            <Field
                              label="执行构建"
                              value={formatBuild(detail.build.runner)}
                              tone="muted"
                            />
                          ) : null}
                        </div>
                      </details>
                    </div>
                  ) : null}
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
                  {detail.derived_params_hash !== null ? (
                    <Field
                      label="来源参数哈希"
                      value={detail.derived_params_hash.slice(0, 16)}
                      tone="muted"
                    />
                  ) : null}
                  {detail.summary.pinned ? (
                    <Field label="产物固定" value="是 · 清理时保留" mono={false} />
                  ) : null}
                  {detail.summary.output_bytes !== null ? (
                    <Field label="产物大小" value={formatBytes(detail.summary.output_bytes)} />
                  ) : null}
                </dl>
                {buildsDiffer(detail.build.created, detail.build.runner) ? (
                  <p className="mt-2 text-meta leading-relaxed text-warning">
                    该任务的命令由另一个构建编译、又由另一个构建执行；排查报错时以日志头部的 build
                    行为准。
                  </p>
                ) : null}
              </Panel>

              {summary?.status === 'done' ? (
                <Panel
                  title="产物校验"
                  description="只读复测编码器、像素格式、容器、faststart、时长与体积比；未校验时不会假定通过。"
                  actions={
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={verifying || offline}
                      onClick={() => void runVerify()}
                    >
                      {verifying ? '校验中…' : verify === null ? '校验成品' : '重新校验'}
                    </Button>
                  }
                >
                  {verifyError ? <ReviewError error={verifyError} /> : null}
                  {verify === null || verifyCounts === null ? null : (
                    <div>
                      <div className="mb-2 flex flex-wrap items-center gap-2">
                        {verifyCounts.fail > 0 ? (
                          <Pill tone="danger">有 {verifyCounts.fail} 项未通过</Pill>
                        ) : verifyCounts.warn > 0 ? (
                          <Pill tone="warn">通过 · {verifyCounts.warn} 项提醒</Pill>
                        ) : verify.passed && verifyCounts.untested === 0 ? (
                          <Pill tone="ok">全部通过</Pill>
                        ) : (
                          <Pill tone="warn">
                            {verify.passed ? '通过' : '未通过'} · {verifyCounts.untested} 项未测
                          </Pill>
                        )}
                        <span className="font-mono text-meta text-muted-foreground">
                          {verify.file_bytes === null ? '大小未知' : formatBytes(verify.file_bytes)}
                          {verify.size_ratio === null
                            ? ''
                            : ` · 体积比 ${verify.size_ratio.toFixed(3)}`}
                        </span>
                      </div>
                      <div className="overflow-hidden rounded-lg border border-border">
                        <Table>
                          <TableHeader>
                            <TableRow className="hover:bg-transparent">
                              <TableHead className="h-8 w-[128px] pl-3 text-2xs">检查</TableHead>
                              <TableHead className="h-8 text-2xs">期望</TableHead>
                              <TableHead className="h-8 pr-3 text-2xs">实测</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {verify.checks.map((check) => (
                              <TableRow key={check.name} className="hover:bg-transparent">
                                <TableCell className="py-1.5 pl-3 text-meta">
                                  <span className="flex items-center gap-1.5">
                                    <CheckMark severity={check.severity} />
                                    <span className="truncate text-muted-foreground">
                                      {CHECK_LABEL[check.name]}
                                    </span>
                                  </span>
                                </TableCell>
                                <TableCell className="max-w-0 truncate py-1.5 font-mono text-meta text-muted-foreground">
                                  {check.expected ?? '—'}
                                </TableCell>
                                <TableCell className="max-w-0 truncate py-1.5 pr-3 font-mono text-meta text-foreground">
                                  {check.actual ?? '—'}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                      <p
                        className="mt-1.5 truncate font-mono text-2xs text-muted-foreground"
                        title={verify.output_path}
                      >
                        {verify.output_path}
                      </p>
                    </div>
                  )}
                </Panel>
              ) : null}

              {isDoneTrial ? (
                <Panel title="画质指标">
                  {metrics === null ? (
                    <p className="text-meta leading-relaxed text-muted-foreground">
                      创建时未开启画质指标；这里只有体积与码率可参考，画面质量请直接对照产物。
                    </p>
                  ) : (
                    <>
                      <dl>
                        <Field
                          label="SSIM"
                          value={metrics.ssim === null ? '未测到' : metrics.ssim.toFixed(4)}
                        />
                        <Field
                          label="PSNR"
                          value={metrics.psnr === null ? '未测到' : `${metrics.psnr.toFixed(2)} dB`}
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
                        <p className="mt-2 text-meta leading-relaxed text-muted-foreground">
                          {metricNote}
                        </p>
                      )}
                    </>
                  )}
                </Panel>
              ) : null}

              {comparisonRows.length > 0 ? (
                <Panel
                  title="同组对比"
                  description={
                    canCompare
                      ? '同一次试编码创建的任务，按创建时间排列；点行切换到该任务。'
                      : '组内至少需要 2 条 trial 才能并排对照。'
                  }
                  actions={
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canCompare}
                      title={canCompare ? '并排比较同组 trial' : '同组至少需要 2 条 trial'}
                      onClick={() => onCompare(taskId)}
                    >
                      对照
                    </Button>
                  }
                >
                  <div className="overflow-hidden rounded-xl border border-border">
                    <div className="flex items-center gap-3 border-b border-border bg-accent px-3 py-1.5 text-2xs text-muted-foreground">
                      <span className="min-w-0 flex-1">任务</span>
                      <span className="w-[64px] shrink-0 text-right">SSIM</span>
                      <span className="w-[76px] shrink-0 text-right">体积</span>
                      <span className="w-[44px] shrink-0 text-right">状态</span>
                    </div>
                    <ul className="divide-y divide-border">
                      {comparisonRows.map((row) => (
                        <li key={row.id}>
                          <button
                            type="button"
                            title={`${row.kind} · ${row.id}`}
                            onClick={() => onOpen(row.id)}
                            className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-accent ${
                              row.id === taskId ? 'bg-accent' : ''
                            }`}
                          >
                            <span className="min-w-0 flex-1 truncate font-mono text-meta text-muted-foreground">
                              {row.id}
                              {row.id === taskId ? (
                                <span className="ml-1.5 text-2xs text-muted-foreground">当前</span>
                              ) : null}
                            </span>
                            <span
                              className={`w-[64px] shrink-0 text-right font-mono text-meta ${
                                row.ssim === null ? 'text-muted-foreground' : 'text-foreground'
                              }`}
                            >
                              {row.ssim === null ? '—' : row.ssim.toFixed(3)}
                            </span>
                            <span className="w-[76px] shrink-0 text-right font-mono text-meta text-muted-foreground">
                              {row.output_bytes === null ? '—' : formatBytes(row.output_bytes)}
                            </span>
                            <span className="w-[44px] shrink-0 text-right text-meta text-muted-foreground">
                              {STATUS_SHORT[row.status]}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {groupTasks.length >= 50 ? (
                    <p className="mt-1.5 text-2xs text-muted-foreground">仅显示前 50 个任务。</p>
                  ) : null}
                </Panel>
              ) : null}

              {showArtifact ? (
                <Panel
                  title="产物预览"
                  actions={
                    <a
                      href={taskFileUrl(taskId)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    >
                      新标签打开
                    </a>
                  }
                  bodyClassName="p-3"
                >
                  {previewFailed ? (
                    <p className="text-2xs text-muted-foreground">产物已清理或不可用</p>
                  ) : (
                    <div className="overflow-hidden rounded-lg border border-border bg-black">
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
                  )}
                </Panel>
              ) : null}

              {isDoneTrial ? (
                <Panel
                  title="交付"
                  description="用这个 trial 的参数生成交付草稿：先在草稿里确认输出路径，确认后才会真正渲染。"
                >
                  {reviewError ? <ReviewError error={reviewError} /> : null}
                  <Button
                    size="sm"
                    className="mt-3"
                    disabled={reviewing || offline}
                    onClick={() => void deriveRender()}
                  >
                    {reviewPhase === 'deriving' ? '创建中…' : '用这个 trial 创建交付'}
                  </Button>
                </Panel>
              ) : null}

              {detail.compiled ? (
                <Panel
                  title="编译结果"
                  actions={
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => void copyArgv(detail.argv.join(' '))}
                    >
                      {copyState === 'copied'
                        ? '已复制'
                        : copyState === 'failed'
                          ? '复制失败'
                          : '复制命令'}
                    </Button>
                  }
                >
                  <div className="border-b py-2 last:border-0">
                    <details className="group">
                      <summary className="cursor-pointer list-none text-meta text-muted-foreground select-none hover:text-foreground">
                        <span className="group-open:hidden">
                          展开编译细节（编码器 · 参数 · 滤镜 · 版本）
                        </span>
                        <span className="hidden group-open:inline">收起编译细节</span>
                      </summary>
                      <dl className="mt-1">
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
                    </details>
                  </div>
                  <pre className="terminal mt-3 max-h-44 overflow-auto rounded-lg px-3 py-2.5 break-all whitespace-pre-wrap">
                    {detail.argv.join(' ')}
                  </pre>
                </Panel>
              ) : null}

              {detail.error ? (
                <Panel
                  title="错误"
                  className="border-destructive/30"
                  headerClassName="border-destructive/20 bg-destructive/5"
                >
                  <p className="font-mono text-body-sm font-medium text-destructive">
                    {detail.error.code} · {detail.error.message}
                  </p>
                  <p className="mt-1 text-meta leading-relaxed text-muted-foreground">
                    {detail.error.hint}
                  </p>
                  {detail.error.details.stderr_tail ? (
                    <pre className="terminal mt-2 max-h-36 overflow-auto rounded-lg px-2.5 py-2 break-all whitespace-pre-wrap">
                      {String(detail.error.details.stderr_tail)}
                    </pre>
                  ) : null}
                </Panel>
              ) : null}

              {detail.warnings.length > 0 ? (
                <Panel title="提示">
                  <ul className="space-y-1.5">
                    {detail.warnings.map((warning) => (
                      <li
                        key={`${warning.code}:${warning.message}`}
                        className="flex items-start gap-2.5 text-body-sm leading-relaxed text-muted-foreground"
                      >
                        <Dot tone="warn" className="mt-1.5" />
                        <span className="min-w-0 break-all">{warning.message}</span>
                      </li>
                    ))}
                  </ul>
                </Panel>
              ) : null}
            </>
          ) : (
            <div className="space-y-3" role="status" aria-busy="true" aria-label="任务载入中">
              <Skeleton className="h-3.5 w-2/5" />
              <Skeleton className="h-3 w-4/5" />
              <Skeleton className="h-3 w-3/5" />
            </div>
          )}
        </div>
        {detail ? (
          <aside className="min-w-0 xl:sticky xl:top-20">
            <Panel
              title="日志"
              description={
                logMode === 'key'
                  ? `关键节点 · 已省略 ${lines.length - visibleLines.length} 行`
                  : `全部输出 · ${lines.length} 行`
              }
              actions={
                <ToggleGroup
                  type="single"
                  value={logMode}
                  onValueChange={(value) => {
                    if (value === 'key' || value === 'all') {
                      setLogMode(value);
                    }
                  }}
                  variant="outline"
                  size="sm"
                  spacing={0}
                  className="w-[120px]"
                  aria-label="日志范围"
                >
                  <ToggleGroupItem value="key" className="flex-1 px-2 text-meta">
                    关键
                  </ToggleGroupItem>
                  <ToggleGroupItem value="all" className="flex-1 px-2 text-meta">
                    全部
                  </ToggleGroupItem>
                </ToggleGroup>
              }
              bodyClassName="p-3"
            >
              <pre
                ref={logRef}
                onScroll={(event) => {
                  const element = event.currentTarget;
                  pinnedRef.current =
                    element.scrollTop + element.clientHeight >= element.scrollHeight - 16;
                }}
                className="terminal h-[360px] overflow-auto rounded-lg px-3 py-2.5 whitespace-pre-wrap xl:h-[calc(100vh-15rem)]"
              >
                {lines.length === 0
                  ? '（暂无输出）'
                  : visibleLines.length === 0
                    ? '（暂无关键节点，切换到“全部”查看原始输出）'
                    : visibleLines.join('\n')}
              </pre>
            </Panel>
          </aside>
        ) : null}
      </div>
    </div>
  );
}

const CHECK_LABEL: Record<VerifyCheck['name'], string> = {
  encoder: '编码器',
  pixel_format: '像素格式',
  container: '容器',
  faststart: '快速启动',
  duration: '时长',
  bytes: '写入字节',
  size_ratio: '体积比',
  target_size: '目标体积',
};

function CheckMark({ severity }: { severity: VerifyCheck['severity'] }) {
  if (severity === 'not_applicable') {
    return <span className="w-3 shrink-0 text-center text-muted-foreground">·</span>;
  }
  const tone =
    severity === 'pass'
      ? 'text-success'
      : severity === 'warn'
        ? 'text-warning'
        : 'text-destructive';
  const glyph = severity === 'pass' ? '✓' : severity === 'warn' ? '!' : '×';
  return <span className={`w-3 shrink-0 text-center font-mono ${tone}`}>{glyph}</span>;
}

function formatBuild(build: TaskBuild): string {
  const commit = build.commit ? `+${build.commit.slice(0, 7)}` : '';
  const boot = build.boot_id ? ` · boot ${build.boot_id.slice(0, 8)}` : '';
  return `${build.version}${commit}${boot}`;
}

function buildsDiffer(created: TaskBuild | null, runner: TaskBuild | null): boolean {
  return (
    created !== null &&
    runner !== null &&
    (created.version !== runner.version || created.commit !== runner.commit)
  );
}

function StatusPill({
  status,
  phase,
}: {
  status: TaskDetail['summary']['status'];
  phase: TaskDetail['summary']['phase'];
}) {
  switch (status) {
    case 'done':
      return <Pill tone="ok">完成</Pill>;
    case 'failed':
      return <Pill tone="danger">失败</Pill>;
    case 'running':
      return <Pill tone="live">{isFinishingPhase(phase) ? '收尾中' : '运行中'}</Pill>;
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
    <div className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5">
      <p className="text-body-sm font-medium text-destructive">{error.message}</p>
      <p className="mt-0.5 break-all text-meta leading-relaxed text-muted-foreground">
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
    case 'measure_failed':
      return '指标测量进程失败，未得到 SSIM/PSNR；请结合体积和画面判断。';
    case 'no_metrics':
      return '测量命令没有输出可解析的指标；请结合体积和画面判断。';
    case 'source_missing':
      return '源文件已不可用，无法生成参考画面；请结合体积和画面判断。';
    default:
      // An absent reason means the row predates reason recording; do not
      // invent a cause such as a geometry mismatch.
      return '指标未生成，未记录具体原因；请结合体积和画面判断。';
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
