import type { SettingsPatch, SettingsView } from '@ffbeacon/contract';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { type ApiError, fetchSettings, toApiError, updateSettings } from '../lib/api';

export interface SettingsService {
  version: string;
  commit: string | null;
  pid: number;
  url: string;
}

interface SettingsDialogProps {
  service: SettingsService | null;
  onClose: () => void;
}

interface Draft {
  ffmpegPath: string;
  ffprobePath: string;
  trial: string;
  render: string;
  tempMiB: string;
  outputDir: string;
}

const MIB = 1024 * 1024;

/**
 * interfaces.md §8: the UI edits only the safe config keys. Execution limits
 * apply to the next queue pump; ffmpeg paths say `restart_required`.
 */
export function SettingsDialog({ service, onClose }: SettingsDialogProps) {
  const [loaded, setLoaded] = useState<SettingsView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchSettings()
      .then((view) => {
        if (!controller.signal.aborted) {
          setLoaded(view);
          setDraft(draftOf(view));
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setLoadError(toApiError(error));
        }
      });
    return () => controller.abort();
  }, []);

  const patch = draft === null ? null : patchOf(draft);
  const invalid = patch === null;

  const save = async (): Promise<void> => {
    if (patch === null) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const result = await updateSettings(patch);
      setLoaded(result);
      setDraft(draftOf(result));
      toast.success(result.restart_required ? '已保存，重启服务后生效' : '设置已保存');
    } catch (error) {
      setSaveError(toApiError(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          onClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={!saving}
        className="flex max-h-[min(720px,calc(100vh-2rem))] w-[min(560px,100%)] flex-col gap-0 p-0 sm:max-w-[560px]"
      >
        <DialogHeader className="gap-0 border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="mt-1 text-base font-semibold tracking-tight">设置</DialogTitle>
          <DialogDescription className="mt-1 text-meta leading-relaxed text-muted-foreground">
            只开放可安全修改的字段；其余 config.json 键原样保留。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {loadError ? (
            <Alert
              variant="destructive"
              className="border-destructive/30 bg-destructive/10 text-destructive"
            >
              <AlertTitle>{loadError.message}</AlertTitle>
              <AlertDescription className="break-all text-muted-foreground">
                {loadError.hint}
              </AlertDescription>
            </Alert>
          ) : null}

          {draft === null && !loadError ? (
            <p className="text-body-sm text-muted-foreground">读取中…</p>
          ) : null}

          {draft !== null ? (
            <>
              <Section title="FFmpeg" hint="重启后生效">
                <Field
                  label="ffmpeg 路径"
                  hint="留空则在 ./bin 与 PATH 中查找"
                  value={draft.ffmpegPath}
                  placeholder="C:\ffmpeg\bin\ffmpeg.exe"
                  onChange={(value) => setDraft({ ...draft, ffmpegPath: value })}
                />
                <Field
                  label="ffprobe 路径"
                  hint="留空则使用 ffmpeg 同目录或 PATH"
                  value={draft.ffprobePath}
                  placeholder="C:\ffmpeg\bin\ffprobe.exe"
                  onChange={(value) => setDraft({ ...draft, ffprobePath: value })}
                />
              </Section>

              <Separator />

              <Section title="队列" hint="立即生效">
                <div className="grid grid-cols-2 gap-3">
                  <Field
                    label="试编码并发"
                    type="number"
                    value={draft.trial}
                    onChange={(value) => setDraft({ ...draft, trial: value })}
                  />
                  <Field
                    label="正式渲染并发"
                    type="number"
                    value={draft.render}
                    onChange={(value) => setDraft({ ...draft, render: value })}
                  />
                  <div className="col-span-2">
                    <Field
                      label="临时目录上限 (MiB)"
                      type="number"
                      value={draft.tempMiB}
                      onChange={(value) => setDraft({ ...draft, tempMiB: value })}
                    />
                  </div>
                </div>
              </Section>

              <Separator />

              <Section title="输出" hint="立即生效">
                <Field
                  label="默认输出目录"
                  hint="留空则输出到源文件旁；必须是已存在的绝对路径"
                  value={draft.outputDir}
                  placeholder="D:\exports"
                  onChange={(value) => setDraft({ ...draft, outputDir: value })}
                />
              </Section>

              <Separator />

              <Section title="服务" hint="只读">
                <div className="rounded-lg border bg-muted/30 px-3 py-1">
                  <ReadRow
                    label="版本"
                    value={
                      service === null
                        ? '—'
                        : `${service.version}${service.commit === null ? '' : `+${service.commit.slice(0, 7)}`}`
                    }
                  />
                  <ReadRow label="进程" value={service === null ? '—' : `pid ${service.pid}`} />
                  <ReadRow label="地址" value={service?.url ?? '—'} />
                  <ReadRow label="配置" value={loaded?.path ?? '—'} />
                </div>
                <p className="text-2xs leading-relaxed text-muted-foreground">
                  仅监听回环地址，其他设备无法访问。
                </p>
              </Section>
            </>
          ) : null}

          {saveError ? (
            <Alert
              variant="destructive"
              className="border-destructive/30 bg-destructive/10 text-destructive"
            >
              <AlertTitle>{saveError.message}</AlertTitle>
              <AlertDescription className="break-all text-muted-foreground">
                {saveError.hint}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>

        <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t border-border bg-muted/40 px-5 py-3.5">
          {invalid && draft !== null ? (
            <span className="mr-auto text-2xs text-warning">并发与临时上限必须是正整数</span>
          ) : null}
          <Button variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            关闭
          </Button>
          <Button size="sm" disabled={saving || invalid} onClick={() => void save()}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-body-sm font-medium text-foreground">{title}</h3>
        {hint ? <span className="text-2xs text-muted-foreground">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

function ReadRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b py-1.5 last:border-0">
      <span className="shrink-0 text-meta text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate font-mono text-meta text-foreground" title={value}>
        {value}
      </span>
    </div>
  );
}

function Field({
  label,
  hint,
  value,
  placeholder,
  type = 'text',
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  placeholder?: string;
  type?: 'text' | 'number';
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-meta font-medium text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        type={type}
        min={type === 'number' ? 1 : undefined}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        className="h-9 font-mono text-meta"
      />
      {hint ? <p className="text-2xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function draftOf(view: SettingsView): Draft {
  return {
    ffmpegPath: view.ffmpeg.path ?? '',
    ffprobePath: view.ffmpeg.ffprobe_path ?? '',
    trial: String(view.execution.trial_concurrency),
    render: String(view.execution.render_concurrency),
    tempMiB: String(Math.round(view.execution.max_temp_bytes / MIB)),
    outputDir: view.output.default_dir ?? '',
  };
}

/** `null` means a number field is empty or not a positive integer. */
function patchOf(draft: Draft): SettingsPatch | null {
  const trial = positiveInt(draft.trial);
  const render = positiveInt(draft.render);
  const tempMiB = positiveInt(draft.tempMiB);
  if (trial === null || render === null || tempMiB === null) {
    return null;
  }
  return {
    ffmpeg: { path: nullableText(draft.ffmpegPath), ffprobe_path: nullableText(draft.ffprobePath) },
    execution: {
      trial_concurrency: trial,
      render_concurrency: render,
      max_temp_bytes: tempMiB * MIB,
    },
    output: { default_dir: nullableText(draft.outputDir) },
  };
}

function positiveInt(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

function nullableText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}
