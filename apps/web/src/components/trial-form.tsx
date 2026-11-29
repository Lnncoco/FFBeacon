import {
  expandParams,
  type MediaFacts,
  type ParamsInput,
  type PresetSummary,
  type SuggestData,
  type TrialPreviewData,
} from '@ffbeacon/contract';
import { CheckCircle2, Sparkles, Wand2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  ApiError,
  apiFieldIssues,
  createTrial,
  fetchPresets,
  fetchSuggest,
  previewTrial,
  toApiError,
} from '../lib/api';
import { issueTextOf } from '../lib/fieldIssues';
import { fetchGuideIndex } from '../lib/guide';
import {
  describeExpanded,
  draftToInput,
  INITIAL_DRAFT,
  type ParamsDraft,
  type Provenance,
  parseSuggestionText,
  provenanceCounts,
  validateDraft,
} from '../lib/paramsDraft';
import { isProbing, type MediaState } from '../lib/useMediaProbe';
import { AiImportDialog } from './ai-import-dialog';
import { AutoSuggestDialog } from './auto-suggest-dialog';
import { ConfirmDialog } from './confirm-dialog';
import { Panel } from './layout';
import { type DraftPatch, ParamsEditor } from './params-editor';
import { PresetManagerDialog } from './preset-manager-dialog';
import { formatBytes, formatDuration } from './source-panel';

interface TrialFormProps {
  media: MediaState;
  onCreated: () => void;
}

interface CreateTarget {
  mediaId: string;
  name: string;
}

interface CreateOutcome {
  createdIds: string[];
  reused: number;
  failures: { name: string; error: ApiError }[];
}

/** What the confirmation sheet showed, frozen so a late probe cannot swap targets. */
interface ConfirmSnapshot {
  targets: CreateTarget[];
  params: ParamsInput;
  metrics: boolean;
  previews: TrialPreviewData[];
}

type Phase = 'idle' | 'previewing' | 'creating' | 'suggesting';

/** Radix Select reserves the empty string; this stands for "no preset". */
const NO_PRESET = '__none';

/**
 * Parameter entry -> compile preview -> confirmation -> enqueue. The UI never
 * imports the compiler: `/api/trial/preview` returns the same plan the runner
 * would use, so what the confirmation sheet shows is what runs.
 */
export function TrialForm({ media, onCreated }: TrialFormProps) {
  const [draft, setDraft] = useState<ParamsDraft>(INITIAL_DRAFT);
  const [provenance, setProvenance] = useState<Provenance>({});
  const [phase, setPhase] = useState<Phase>('idle');
  const [aiOpen, setAiOpen] = useState(false);
  const [presets, setPresets] = useState<PresetSummary[]>([]);
  const [presetName, setPresetName] = useState('');
  const [presetError, setPresetError] = useState<string | null>(null);
  const [managerOpen, setManagerOpen] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmSnapshot | null>(null);
  const [autoSuggest, setAutoSuggest] = useState<SuggestData | null>(null);
  const [autoError, setAutoError] = useState<ApiError | null>(null);
  const [autoName, setAutoName] = useState('');
  const [apiError, setApiError] = useState<ApiError | null>(null);
  const [outcome, setOutcome] = useState<CreateOutcome | null>(null);
  const [metrics, setMetrics] = useState(false);
  const submitting = useRef(false);

  const loadPresets = useCallback(async (): Promise<void> => {
    try {
      const rows = await fetchPresets();
      setPresets(rows);
      setPresetName((current) =>
        current !== '' && !rows.some((preset) => preset.name === current) ? '' : current,
      );
    } catch {
      // Presets are an optional starting point; the editor works without them.
    }
  }, []);

  useEffect(() => {
    void loadPresets();
  }, [loadPresets]);

  const issues = useMemo(() => validateDraft(draft), [draft]);
  const counts = provenanceCounts(provenance);
  const digest = useMemo(() => digestOf(media), [media]);

  const summary = useMemo(() => {
    const expanded = expandParams(draftToInput(draft));
    if (!expanded.ok) {
      return null;
    }
    return describeExpanded(expanded.params).filter(
      (row) => !['字幕'].includes(row.label) || row.value !== '不保留字幕',
    );
  }, [draft]);

  const targets = useMemo<CreateTarget[]>(() => {
    if (media.status === 'ready') {
      return [{ mediaId: media.data.media_id, name: fileNameOf(media.path) }];
    }
    if (media.status === 'batch') {
      return media.items.flatMap((item) =>
        item.probe.status === 'ready' && item.selected
          ? [{ mediaId: item.probe.data.media_id, name: item.name }]
          : [],
      );
    }
    return [];
  }, [media]);

  const pending = isProbing(media);
  const busy = phase !== 'idle';
  // Copy keeps the source frames, so SSIM/PSNR would always read 1.0.
  const metricsEffective = metrics && draft.mode !== 'copy';

  const update = (patch: DraftPatch, keys: string[]): void => {
    setDraft((current) => {
      const { advanced, ...rest } = patch;
      const next: ParamsDraft = { ...current, ...rest };
      if (advanced !== undefined) {
        next.advanced = { ...current.advanced, ...advanced };
      }
      return next;
    });
    setProvenance((current) => {
      const next = { ...current };
      for (const key of keys) {
        next[key] = 'user';
      }
      return next;
    });
    setOutcome(null);
    setApiError(null);
    // A changed field diverges from the preset it came from.
    setPresetName('');
    setPresetError(null);
  };

  const applySuggestion = (next: ParamsDraft, source: Provenance): void => {
    setDraft(next);
    setProvenance((current) => ({ ...current, ...source }));
    setAiOpen(false);
    setPresetName('');
    setPresetError(null);
    setOutcome(null);
    setApiError(null);
  };

  /**
   * A preset expands into the editor like an AI suggestion: the draft stays the
   * single editable truth, and every field it touched is an explicit user choice.
   */
  const applyPreset = (name: string): void => {
    const preset = presets.find((item) => item.name === name);
    if (preset === undefined) {
      return;
    }
    const parsed = parseSuggestionText(JSON.stringify(preset.params), draft);
    if (!parsed.ok) {
      setPresetName('');
      setPresetError(parsed.message);
      return;
    }
    const source: Provenance = {};
    for (const key of Object.keys(parsed.suggestion.provenance)) {
      source[key] = 'user';
    }
    applySuggestion(parsed.suggestion.draft, source);
    setPresetName(name);
  };

  const startPreview = async (): Promise<void> => {
    if (targets.length === 0 || pending || busy) {
      return;
    }
    if (issues.length > 0) {
      document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    setPhase('previewing');
    setApiError(null);
    setOutcome(null);
    const snapshot = targets;
    const params = draftToInput(draft);
    try {
      const previews = await previewTargets(snapshot, params);
      setConfirm({ targets: snapshot, params, metrics: metricsEffective, previews });
    } catch (cause) {
      setApiError(toApiError(cause));
    } finally {
      setPhase('idle');
    }
  };

  /** `trial --auto`: suggest picks 2-3 tiers; the sheet confirms before enqueue. */
  const startAuto = async (): Promise<void> => {
    const single = targets.length === 1 ? targets[0] : null;
    if (single === undefined || single === null || pending || busy) {
      return;
    }
    setPhase('suggesting');
    setApiError(null);
    setOutcome(null);
    setAutoError(null);
    setAutoName(single.name);
    try {
      setAutoSuggest(await fetchSuggest({ media_id: single.mediaId }));
    } catch (cause) {
      setApiError(toApiError(cause));
    } finally {
      setPhase('idle');
    }
  };

  const createAuto = async (): Promise<void> => {
    if (submitting.current || autoSuggest === null) {
      return;
    }
    submitting.current = true;
    setPhase('creating');
    setAutoError(null);
    try {
      const result = await createTrial({
        media_id: autoSuggest.media_id,
        auto: true,
        dedupe: true,
        metrics: metricsEffective,
        created_by: 'user',
      });
      setOutcome({
        createdIds: result.tasks.map((task) => task.id),
        reused: result.tasks.filter((task) => task.reused_from !== null).length,
        failures: [],
      });
      setAutoSuggest(null);
      onCreated();
    } catch (cause) {
      // Keep the sheet open with the error inline; retry reuses the tiers.
      setAutoError(toApiError(cause));
    } finally {
      setPhase('idle');
      submitting.current = false;
    }
  };

  const create = async (): Promise<void> => {
    if (submitting.current || confirm === null) {
      return;
    }
    submitting.current = true;
    setPhase('creating');
    const params = confirm.params;
    const createdIds: string[] = [];
    let reused = 0;
    const failures: CreateOutcome['failures'] = [];
    // One request per file keeps `/api/trial` unchanged; dedupe still reuses
    // an earlier result for the same media and params.
    for (const target of confirm.targets) {
      try {
        const result = await createTrial({
          media_id: target.mediaId,
          params,
          dedupe: true,
          metrics: confirm.metrics,
          created_by: 'user',
        });
        createdIds.push(...result.tasks.map((task) => task.id));
        reused += result.tasks.filter((task) => task.reused_from !== null).length;
      } catch (cause) {
        failures.push({ name: target.name, error: toApiError(cause) });
      }
    }
    setOutcome({ createdIds, reused, failures });
    setConfirm(null);
    setPhase('idle');
    submitting.current = false;
    if (createdIds.length > 0) {
      onCreated();
    }
  };

  const allFailed =
    media.status === 'error' ||
    (digest.files > 0 && digest.ready === 0 && digest.failed === digest.files);

  const buttonLabel =
    phase === 'creating'
      ? '创建中…'
      : phase === 'previewing'
        ? '生成预览…'
        : phase === 'suggesting'
          ? '生成候选…'
          : pending
            ? '等待探测完成'
            : targets.length === 0
              ? media.status === 'empty'
                ? '先选择源文件'
                : hasReadyBatch(media)
                  ? '未勾选任何文件'
                  : allFailed
                    ? '没有可入队的文件'
                    : '先探测源文件'
              : targets.length > 1
                ? `预览并创建 ${targets.length} 个任务`
                : '预览并确认';

  const buttonHint = pending
    ? digest.files === 0
      ? '源文件正在探测'
      : `正在探测 ${digest.ready + digest.failed}/${digest.files}`
    : targets.length === 0
      ? hasReadyBatch(media) && !allFailed
        ? '在上方源文件列表里勾选要处理的文件'
        : allFailed
          ? '修正路径或失败原因后重新探测'
          : null
      : targets.length > 1
        ? `同一套参数应用到 ${targets.length} 个文件`
        : '预览只读；确认后才写入临时目录';

  const selectedPreset = presets.find((item) => item.name === presetName) ?? null;

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
      <Panel
        id="params"
        title="② 核对参数"
        description="逐项核对；预览确认后才入队"
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              disabled={pending || busy || targets.length !== 1}
              title={
                targets.length !== 1
                  ? '自动三档按单个文件给出候选；多文件请用同一套参数预览'
                  : '按源特征生成三档候选，确认后创建试编码'
              }
              onClick={() => void startAuto()}
            >
              <Wand2 className="text-brand" />
              自动三档
            </Button>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => setAiOpen(true)}>
              <Sparkles className="text-brand" />
              AI 建议
            </Button>
            <Select
              value={presetName === '' ? NO_PRESET : presetName}
              onValueChange={(value) => applyPreset(value === NO_PRESET ? '' : value)}
            >
              <SelectTrigger
                size="sm"
                aria-label="套用预设"
                className="w-[140px] text-meta"
                title={selectedPreset?.description ?? '把预设参数填入下方编辑器，确认后再入队'}
              >
                <SelectValue placeholder="套用预设…" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PRESET}>套用预设…</SelectItem>
                {presets.map((preset) => (
                  <SelectItem key={preset.id} value={preset.name}>
                    {preset.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button variant="ghost" size="xs" onClick={() => setManagerOpen(true)}>
              管理
            </Button>
            <GuideLink />
          </>
        }
        bodyClassName="flex flex-col gap-4"
      >
        {counts.ai > 0 ? (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-brand/25 bg-brand/5 px-3 py-2 text-meta">
            <Sparkles className="size-3.5 text-brand" aria-hidden="true" />
            <span>
              AI 建议已载入 <b className="font-semibold text-brand">{counts.ai}</b> 项
            </span>
            {counts.user > 0 ? (
              <span className="text-muted-foreground">· 你调整了 {counts.user} 项</span>
            ) : null}
          </div>
        ) : null}

        <ParamsEditor
          draft={draft}
          provenance={provenance}
          issues={issues}
          onChange={update}
          audioTracks={media.status === 'ready' ? media.data.facts.audio : undefined}
        />
      </Panel>

      <aside id="confirm" className="min-w-0 scroll-mt-24 space-y-3 xl:sticky xl:top-[76px]">
        {presetError !== null ? (
          <Alert variant="destructive">
            <AlertTitle>预设无法套用</AlertTitle>
            <AlertDescription>{presetError}</AlertDescription>
          </Alert>
        ) : null}
        {apiError !== null ? <ErrorBlock error={apiError} /> : null}

        <section className="overflow-hidden rounded-xl border bg-card">
          <header className="flex items-center justify-between gap-2 border-b px-4 py-2.5">
            <h2 className="text-body font-semibold tracking-tight">③ 确认与入队</h2>
            <span className="font-mono text-2xs text-muted-foreground">
              {digest.files === 0 ? '未选择源' : `${digest.files} 个文件`}
            </span>
          </header>

          <SourceDigestView digest={digest} probing={pending} />

          {digest.flags.some((flag) => flag.startsWith('HDR')) ? (
            <p className="border-t px-4 py-2.5 text-meta leading-relaxed text-muted-foreground">
              HDR 源：试编码会自动 tonemap 到 SDR（tonemap=auto）。
              <button
                type="button"
                className="ml-1 text-brand underline-offset-2 hover:underline"
                onClick={() => window.open('/guide/hdr', '_blank', 'noopener')}
              >
                了解色调映射
              </button>
            </p>
          ) : null}

          <div className="px-4 py-3">
            {issues.length > 0 ? (
              <div className="mb-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2">
                <p className="text-meta font-medium text-destructive">
                  参数有 {issues.length} 处需要修正
                </p>
                <ul className="mt-1 space-y-0.5 text-meta leading-relaxed text-destructive">
                  {issues.slice(0, 3).map((issue) => (
                    <li key={`${issue.field}:${issue.message}`}>
                      <button
                        type="button"
                        className="rounded-sm text-left underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                        title="滚动到参数区并聚焦第一个出错字段"
                        onClick={() => {
                          document.getElementById('params')?.scrollIntoView({
                            behavior: 'smooth',
                            block: 'start',
                          });
                          requestAnimationFrame(() => {
                            document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
                          });
                        }}
                      >
                        {issue.message}
                      </button>
                    </li>
                  ))}
                </ul>
                {issues.length > 3 ? (
                  <p className="mt-1 text-2xs text-destructive/80">
                    另有 {issues.length - 3} 处，修正上面的字段后会自动更新
                  </p>
                ) : null}
              </div>
            ) : null}
            {summary === null ? (
              <p className="text-meta text-destructive">修正标红项后才能预览命令。</p>
            ) : (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                {summary.map((row) => (
                  <div key={row.label} className="contents">
                    <dt className="text-meta text-muted-foreground">{row.label}</dt>
                    <dd
                      className="min-w-0 truncate text-right font-mono text-meta text-foreground"
                      title={row.value}
                    >
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>

          <div className="space-y-2.5 border-t bg-muted/30 px-4 py-3">
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2">
              <span className="min-w-0">
                <span className="block text-meta font-medium">测量画质指标</span>
                <span className="block text-2xs text-muted-foreground">
                  {draft.mode === 'copy'
                    ? '直通时画面与原片一致，无需测量'
                    : '完成后再测 SSIM/PSNR，耗时更长；不测量时只记录体积与码率'}
                </span>
              </span>
              <Switch
                checked={metricsEffective}
                onCheckedChange={setMetrics}
                aria-label="测量画质指标"
                disabled={busy || draft.mode === 'copy'}
              />
            </div>
            <Button
              className="h-10 w-full text-body"
              disabled={targets.length === 0 || pending || busy || issues.length > 0}
              onClick={() => void startPreview()}
            >
              {buttonLabel}
            </Button>
            {buttonHint === null ? null : (
              <p className="text-center text-meta leading-relaxed text-muted-foreground">
                {buttonHint}
              </p>
            )}
          </div>
        </section>

        {outcome !== null && outcome.failures.length > 0 ? (
          <FailureBlock outcome={outcome} />
        ) : null}
        {outcome !== null && outcome.createdIds.length > 0 ? (
          <CreatedBlock outcome={outcome} />
        ) : null}
      </aside>

      {managerOpen ? (
        <PresetManagerDialog
          presets={presets}
          currentParams={draftToInput(draft)}
          onClose={() => setManagerOpen(false)}
          onChanged={() => void loadPresets()}
        />
      ) : null}

      {aiOpen ? (
        <AiImportDialog
          base={draft}
          onClose={() => setAiOpen(false)}
          onApply={(next, source) => applySuggestion(next, source)}
        />
      ) : null}

      {confirm !== null ? (
        <ConfirmDialog
          names={confirm.targets.map((target) => target.name)}
          previews={confirm.previews}
          provenance={provenance}
          metrics={confirm.metrics}
          creating={phase === 'creating'}
          onClose={() => setConfirm(null)}
          onConfirm={() => void create()}
        />
      ) : null}

      {autoSuggest !== null ? (
        <AutoSuggestDialog
          suggest={autoSuggest}
          name={autoName}
          creating={phase === 'creating'}
          error={autoError}
          onClose={() => {
            setAutoSuggest(null);
            setAutoError(null);
          }}
          onConfirm={() => void createAuto()}
        />
      ) : null}
    </div>
  );
}

interface SourceDigest {
  files: number;
  ready: number;
  failed: number;
  durationMs: number | null;
  durationPartial: boolean;
  bytes: number | null;
  bytesPartial: boolean;
  flags: string[];
}

function hasReadyBatch(media: MediaState): boolean {
  return media.status === 'batch' && media.items.some((item) => item.probe.status === 'ready');
}

function digestOf(media: MediaState): SourceDigest {
  if (media.status === 'ready') {
    const facts = media.data.facts;
    return {
      files: 1,
      ready: 1,
      failed: 0,
      durationMs: facts.duration_ms,
      durationPartial: false,
      bytes: facts.size,
      bytesPartial: false,
      flags: flagsOf([facts]),
    };
  }
  if (media.status !== 'batch') {
    return {
      files: 0,
      ready: 0,
      failed: 0,
      durationMs: null,
      durationPartial: false,
      bytes: null,
      bytesPartial: false,
      flags: [],
    };
  }
  let ready = 0;
  let failed = 0;
  let durationMs = 0;
  let durationCount = 0;
  let bytes = 0;
  let bytesCount = 0;
  const factsList: MediaFacts[] = [];
  const chosen = media.items.filter((item) => item.selected);
  for (const item of media.items) {
    if (item.probe.status === 'error') {
      failed += 1;
    }
  }
  for (const item of chosen) {
    if (item.probe.status === 'ready') {
      ready += 1;
      factsList.push(item.probe.data.facts);
      if (item.probe.data.facts.duration_ms !== null) {
        durationMs += item.probe.data.facts.duration_ms;
        durationCount += 1;
      }
    }
    if (item.size !== null) {
      bytes += item.size;
      bytesCount += 1;
    }
  }
  return {
    files: chosen.length,
    ready,
    failed,
    durationMs: durationCount > 0 ? durationMs : null,
    durationPartial: durationCount < chosen.length,
    bytes: bytesCount > 0 ? bytes : null,
    bytesPartial: bytesCount < chosen.length,
    flags: flagsOf(factsList),
  };
}

function flagsOf(factsList: MediaFacts[]): string[] {
  let hdr = 0;
  let vfr = 0;
  let silent = 0;
  for (const facts of factsList) {
    if (facts.hdr) {
      hdr += 1;
    }
    if (facts.vfr) {
      vfr += 1;
    }
    if (facts.audio.length === 0) {
      silent += 1;
    }
  }
  return [
    hdr > 0 ? `HDR ${hdr}` : null,
    vfr > 0 ? `VFR ${vfr}` : null,
    silent > 0 ? `无音轨 ${silent}` : null,
  ].filter((value): value is string => value !== null);
}

function SourceDigestView({ digest, probing }: { digest: SourceDigest; probing: boolean }) {
  if (digest.files === 0) {
    return null;
  }
  return (
    <div className="space-y-2 border-b bg-muted/20 px-4 py-3">
      <dl className="grid grid-cols-3 gap-2">
        <DigestCell label="已探测" value={`${digest.ready}/${digest.files}`} />
        <DigestCell
          label="总时长"
          value={
            (digest.durationPartial && digest.durationMs !== null ? '≥ ' : '') +
            formatDuration(digest.durationMs)
          }
        />
        <DigestCell
          label="总体积"
          value={
            digest.bytes === null
              ? '—'
              : `${digest.bytesPartial ? '≥ ' : ''}${formatBytes(digest.bytes)}`
          }
        />
      </dl>
      {probing ? (
        <p className="flex items-center gap-1.5 text-meta text-muted-foreground">
          <span className="size-[6px] animate-pulse rounded-full bg-brand" aria-hidden="true" />
          探测中 {digest.ready + digest.failed}/{digest.files}
        </p>
      ) : null}
      {digest.failed > 0 ? (
        <p className="text-meta text-destructive">
          {digest.failed} 个文件探测失败，不会进入本次任务
        </p>
      ) : null}
      {digest.flags.length > 0 ? (
        <p className="text-meta text-warning">需留意：{digest.flags.join(' · ')}</p>
      ) : null}
    </div>
  );
}

function DigestCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate font-mono text-meta font-medium" title={value}>
        {value}
      </dd>
    </div>
  );
}

async function previewTargets(
  targets: CreateTarget[],
  params: ParamsInput,
): Promise<TrialPreviewData[]> {
  const results = new Array<TrialPreviewData>(targets.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(3, targets.length) }, async () => {
    while (cursor < targets.length) {
      const index = cursor;
      cursor += 1;
      const target = targets[index];
      if (target === undefined) {
        return;
      }
      try {
        results[index] = await previewTrial({ media_id: target.mediaId, params });
      } catch (cause) {
        const error = toApiError(cause);
        throw new ApiError(
          error.code,
          `${target.name}：${error.message}`,
          error.hint,
          error.details,
        );
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function ErrorBlock({ error }: { error: ApiError }) {
  const fields = apiFieldIssues(error.details);
  return (
    <Alert variant="destructive">
      <AlertTitle>{error.message}</AlertTitle>
      <AlertDescription>{error.hint}</AlertDescription>
      {fields.length > 0 ? (
        <ul className="mt-1 space-y-0.5 text-meta leading-relaxed">
          {fields.map((issue) => (
            <li key={`${issue.field}:${issue.reason}`} title={`${issue.field}: ${issue.reason}`}>
              {issueTextOf(issue)}
            </li>
          ))}
        </ul>
      ) : null}
    </Alert>
  );
}

function FailureBlock({ outcome }: { outcome: CreateOutcome }) {
  const first = outcome.failures[0];
  if (!first) {
    return null;
  }
  return (
    <Alert variant="destructive">
      <AlertTitle>
        {outcome.failures.length === 1
          ? `${first.name}：${first.error.message}`
          : `${outcome.failures.length} 个文件创建失败：${first.error.message}`}
      </AlertTitle>
      <AlertDescription>{first.error.hint}</AlertDescription>
      {outcome.failures.length > 1 ? (
        <p className="mt-1 break-all font-mono text-meta leading-relaxed">
          {outcome.failures.map((failure) => failure.name).join('　')}
        </p>
      ) : null}
    </Alert>
  );
}

function CreatedBlock({ outcome }: { outcome: CreateOutcome }) {
  return (
    <div className="rounded-lg border border-success/30 bg-success/10 px-4 py-3">
      <p className="flex items-center gap-1.5 text-body-sm font-medium text-success">
        <CheckCircle2 className="size-4" aria-hidden="true" />
        已入队 {outcome.createdIds.length} 个任务
      </p>
      <p className="mt-1 break-all font-mono text-meta text-muted-foreground">
        {outcome.createdIds.join('  ')}
      </p>
      {outcome.reused > 0 ? (
        <p className="mt-1 text-meta text-muted-foreground">其中 {outcome.reused} 个复用已有结果</p>
      ) : null}
    </div>
  );
}

function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

/** Visible only when the build shipped the guide slices (docs/design.md §7). */
function GuideLink() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    void fetchGuideIndex().then((sections) => {
      if (live) {
        setAvailable(sections !== null);
      }
    });
    return () => {
      live = false;
    };
  }, []);
  if (!available) {
    return null;
  }
  return (
    <Button
      variant="ghost"
      size="xs"
      title="查看随应用分发的 FFmpeg 指南（新标签页打开，不打断当前参数）"
      onClick={() => window.open('/guide', '_blank', 'noopener')}
    >
      指南
    </Button>
  );
}
