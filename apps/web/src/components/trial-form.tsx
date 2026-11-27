import type { ParamsInput, PresetSummary, TrialPreviewData } from '@ffbeacon/contract';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiError, createTrial, fetchPresets, previewTrial, toApiError } from '../lib/api';
import {
  draftToInput,
  INITIAL_DRAFT,
  type ParamsDraft,
  type Provenance,
  parseSuggestionText,
  validateDraft,
} from '../lib/paramsDraft';
import { isProbing, type MediaState } from '../lib/useMediaProbe';
import { AiImportDialog } from './ai-import-dialog';
import { ConfirmDialog } from './confirm-dialog';
import { type DraftPatch, ParamsEditor } from './params-editor';
import { Card } from './ui';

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

type Phase = 'idle' | 'previewing' | 'creating';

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
  const [confirm, setConfirm] = useState<TrialPreviewData[] | null>(null);
  const [apiError, setApiError] = useState<ApiError | null>(null);
  const [outcome, setOutcome] = useState<CreateOutcome | null>(null);

  useEffect(() => {
    let stopped = false;
    void fetchPresets()
      .then((rows) => {
        if (!stopped) {
          setPresets(rows);
        }
      })
      .catch(() => {
        // Presets are an optional starting point; the editor works without them.
      });
    return () => {
      stopped = true;
    };
  }, []);

  const issues = useMemo(() => validateDraft(draft), [draft]);

  const targets = useMemo<CreateTarget[]>(() => {
    if (media.status === 'ready') {
      return [{ mediaId: media.data.media_id, name: fileNameOf(media.path) }];
    }
    if (media.status === 'batch') {
      return media.items.flatMap((item) =>
        item.probe.status === 'ready'
          ? [{ mediaId: item.probe.data.media_id, name: item.name }]
          : [],
      );
    }
    return [];
  }, [media]);

  const pending = isProbing(media);
  const busy = phase !== 'idle';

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
    try {
      const previews = await previewTargets(targets, draftToInput(draft));
      setConfirm(previews);
    } catch (cause) {
      setApiError(toApiError(cause));
    } finally {
      setPhase('idle');
    }
  };

  const create = async (): Promise<void> => {
    setPhase('creating');
    const params = draftToInput(draft);
    const createdIds: string[] = [];
    let reused = 0;
    const failures: CreateOutcome['failures'] = [];
    // One request per file keeps `/api/trial` unchanged; dedupe still reuses
    // an earlier result for the same media and params.
    for (const target of targets) {
      try {
        const result = await createTrial({
          media_id: target.mediaId,
          params,
          dedupe: true,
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
    if (createdIds.length > 0) {
      onCreated();
    }
  };

  const buttonLabel =
    phase === 'creating'
      ? '创建中…'
      : phase === 'previewing'
        ? '生成预览…'
        : pending
          ? '探测中…'
          : targets.length === 0
            ? '先探测源文件'
            : targets.length > 1
              ? `预览并创建 ${targets.length} 个任务`
              : '预览并确认';

  const selectedPreset = presets.find((item) => item.name === presetName) ?? null;

  return (
    <Card
      index="02"
      label="PARAMS"
      title="试编码参数"
      subtitle="入队前确认"
      id="params"
      className="flex h-full flex-col"
      bodyClassName="flex flex-1 flex-col"
      actions={
        <div className="flex items-center gap-2">
          <select
            aria-label="套用预设"
            value={presetName}
            onChange={(event) => applyPreset(event.target.value)}
            className="input-field h-7 w-[150px] py-0 text-[12px]"
            title={selectedPreset?.description ?? '把预设参数填入下方编辑器，确认后再入队'}
          >
            <option value="">套用预设…</option>
            {presets.map((preset) => (
              <option key={preset.id} value={preset.name}>
                {preset.name}
              </option>
            ))}
          </select>
          <Button variant="ghost" size="xs" onClick={() => setAiOpen(true)}>
            导入 AI 建议
          </Button>
        </div>
      }
    >
      <ParamsEditor draft={draft} provenance={provenance} issues={issues} onChange={update} />

      <div className="mt-4 space-y-2.5 empty:hidden">
        {presetError !== null ? (
          <p className="rounded-xl border border-[color:rgba(207,34,46,0.25)] bg-[rgba(207,34,46,0.06)] px-4 py-2.5 text-[12.5px] text-[var(--danger)]">
            预设无法套用：{presetError}
          </p>
        ) : null}
        {apiError !== null ? <ErrorBlock error={apiError} /> : null}
        {outcome !== null && (outcome.failures.length > 0 || outcome.createdIds.length > 0) ? (
          <>
            {outcome.failures.length > 0 ? <FailureBlock outcome={outcome} /> : null}
            {outcome.createdIds.length > 0 ? <CreatedBlock outcome={outcome} /> : null}
          </>
        ) : null}
        {apiError === null && outcome === null && media.status === 'empty' ? (
          <p className="text-[12.5px] leading-relaxed text-[var(--faint)]">
            先探测源文件，再预览命令；参数可手动调整，也可以先导入 AI 建议再逐项确认。
          </p>
        ) : null}
      </div>

      <div className="mt-auto pt-4">
        <Button
          className="h-11 w-full text-[14px]"
          disabled={targets.length === 0 || pending || busy}
          onClick={() => void startPreview()}
        >
          <span>{buttonLabel}</span>
          {targets.length > 0 && !pending && !busy ? <span aria-hidden="true">→</span> : null}
        </Button>
        <p className="mt-2.5 text-center text-[12px] text-[var(--faint)]">
          {targets.length > 1
            ? `同一套参数应用于 ${targets.length} 个文件；先预览命令，确认后才入队。`
            : '先预览将执行的命令；确认后才会写入临时目录。'}
        </p>
      </div>

      {aiOpen ? (
        <AiImportDialog
          base={draft}
          onClose={() => setAiOpen(false)}
          onApply={(next, source) => applySuggestion(next, source)}
        />
      ) : null}

      {confirm !== null ? (
        <ConfirmDialog
          names={targets.map((target) => target.name)}
          previews={confirm}
          provenance={provenance}
          creating={phase === 'creating'}
          onClose={() => setConfirm(null)}
          onConfirm={() => void create()}
        />
      ) : null}
    </Card>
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
  const fields = paramFieldIssues(error.details);
  return (
    <div className="rounded-xl border border-[color:rgba(207,34,46,0.25)] bg-[rgba(207,34,46,0.06)] px-4 py-3">
      <p className="text-[13px] font-medium text-[var(--danger)]">{error.message}</p>
      <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted-2)]">{error.hint}</p>
      {fields.length > 0 ? (
        <ul className="mt-1.5 space-y-0.5 font-mono text-[11.5px] leading-relaxed text-[var(--muted-2)]">
          {fields.map((issue) => (
            <li key={`${issue.field}:${issue.reason}`}>
              {issue.field}: {issue.reason}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function FailureBlock({ outcome }: { outcome: CreateOutcome }) {
  const first = outcome.failures[0];
  if (!first) {
    return null;
  }
  return (
    <div className="rounded-xl border border-[color:rgba(207,34,46,0.25)] bg-[rgba(207,34,46,0.06)] px-4 py-3">
      <p className="text-[13px] font-medium text-[var(--danger)]">
        {outcome.failures.length === 1
          ? `${first.name}：${first.error.message}`
          : `${outcome.failures.length} 个文件创建失败：${first.error.message}`}
      </p>
      <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted-2)]">{first.error.hint}</p>
      {outcome.failures.length > 1 ? (
        <p className="mt-1.5 break-all font-mono text-[11.5px] leading-relaxed text-[var(--muted-2)]">
          {outcome.failures.map((failure) => failure.name).join('　')}
        </p>
      ) : null}
    </div>
  );
}

function CreatedBlock({ outcome }: { outcome: CreateOutcome }) {
  return (
    <div className="rounded-xl border border-[color:rgba(26,127,55,0.25)] bg-[rgba(26,127,55,0.06)] px-4 py-3">
      <p className="text-[13px] font-medium text-[var(--ok)]">
        已入队 {outcome.createdIds.length} 个任务
      </p>
      <p className="mt-1 break-all font-mono text-[11.5px] text-[var(--muted-2)]">
        {outcome.createdIds.join('  ')}
      </p>
      {outcome.reused > 0 ? (
        <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--faint)]">
          其中 {outcome.reused} 个复用已有结果
        </p>
      ) : null}
    </div>
  );
}

function paramFieldIssues(details: Record<string, unknown>): { field: string; reason: string }[] {
  const raw = details.fields;
  if (!Array.isArray(raw)) {
    return [];
  }
  const issues: { field: string; reason: string }[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.field === 'string' && typeof record.reason === 'string') {
      issues.push({ field: record.field, reason: record.reason });
    }
  }
  return issues;
}

function fileNameOf(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}
