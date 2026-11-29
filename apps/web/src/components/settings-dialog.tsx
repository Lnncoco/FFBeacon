import type {
  DoctorData,
  FfmpegInstallState,
  SettingsPatch,
  SettingsView,
} from '@ffbeacon/contract';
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
import {
  type ApiError,
  fetchDoctor,
  fetchFfmpegInstall,
  fetchSettings,
  startFfmpegInstall,
  toApiError,
  updateSettings,
} from '../lib/api';

export interface SettingsService {
  version: string;
  commit: string | null;
  pid: number;
  url: string;
}

interface SettingsDialogProps {
  service: SettingsService | null;
  ffmpegMissing: boolean;
  onFfmpegChanged: () => void;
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
export function SettingsDialog({
  service,
  ffmpegMissing,
  onFfmpegChanged,
  onClose,
}: SettingsDialogProps) {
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
                <DoctorCard ffmpegMissing={ffmpegMissing} onFfmpegChanged={onFfmpegChanged} />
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

/**
 * On-demand capability check (plan.md M7 #6) plus the one-click fetch
 * (docs/spec.md §5.8): not checked / checking / result, and while ffmpeg is
 * missing an install button driven by the 500ms state poll.
 */
const INSTALLING_STAGES = new Set(['downloading', 'verifying', 'extracting']);

function DoctorCard({
  ffmpegMissing,
  onFfmpegChanged,
}: {
  ffmpegMissing: boolean;
  onFfmpegChanged: () => void;
}) {
  const [doctor, setDoctor] = useState<DoctorData | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [checking, setChecking] = useState(false);
  const [install, setInstall] = useState<FfmpegInstallState | null>(null);
  const [starting, setStarting] = useState(false);

  const check = async (): Promise<void> => {
    setChecking(true);
    setError(null);
    try {
      setDoctor(await fetchDoctor(true));
    } catch (cause) {
      setDoctor(null);
      setError(toApiError(cause));
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    let live = true;
    void fetchFfmpegInstall()
      .then((state) => {
        if (live) {
          setInstall(state);
        }
      })
      .catch(() => {
        // A dev build without the endpoint simply has no install row.
      });
    return () => {
      live = false;
    };
  }, []);

  const installing = install !== null && INSTALLING_STAGES.has(install.stage);

  // The poll intentionally uses the latest check() closure; the installing flag is its trigger.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional closure
  useEffect(() => {
    if (!installing) {
      return;
    }
    const timer = setInterval(() => {
      void fetchFfmpegInstall()
        .then((state) => {
          setInstall(state);
          if (state.stage === 'done') {
            toast.success(
              state.version === null ? 'ffmpeg 已安装' : `ffmpeg ${state.version} 已安装`,
            );
            void check();
            // The app-level banner still says "missing" until info reloads.
            onFfmpegChanged();
          } else if (state.stage === 'error') {
            toast.error('ffmpeg 获取失败', { description: state.error?.hint });
          }
        })
        .catch(() => {
          // Keep polling; a transient read failure is not the install state.
        });
    }, 500);
    return () => clearInterval(timer);
  }, [installing]);

  const startInstall = async (): Promise<void> => {
    setStarting(true);
    try {
      setInstall(await startFfmpegInstall());
    } catch (cause) {
      const failure = toApiError(cause);
      toast.error(failure.message, { description: failure.hint });
    } finally {
      setStarting(false);
    }
  };

  const verified = doctor?.encoders.filter((encoder) => encoder.verified) ?? [];
  const failed = doctor?.encoders.filter((encoder) => !encoder.verified) ?? [];
  const showInstall = (ffmpegMissing || install !== null) && doctor === null;

  return (
    <div className="rounded-lg border bg-muted/30 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-meta font-medium">本机能力</span>
        <Button variant="outline" size="xs" disabled={checking} onClick={() => void check()}>
          {checking ? '检测中…' : doctor === null ? '检测本机能力' : '重新检测'}
        </Button>
      </div>
      {showInstall ? (
        <div className="mt-2 rounded-md border border-dashed bg-card/60 px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="xs"
              variant={ffmpegMissing ? 'default' : 'outline'}
              disabled={installing || starting}
              onClick={() => void startInstall()}
            >
              {installing ? '获取中…' : '一键获取 ffmpeg'}
            </Button>
            <span className="text-2xs leading-relaxed text-muted-foreground">
              {installLabel(install, ffmpegMissing)}
            </span>
          </div>
          {install?.stage === 'error' && install.error !== null ? (
            <p className="mt-1 break-all text-2xs leading-relaxed text-destructive">
              {install.error.message} {install.error.hint}
            </p>
          ) : null}
        </div>
      ) : null}
      {error !== null ? (
        <p className="mt-1.5 break-all text-2xs leading-relaxed text-destructive">
          {error.message} {error.hint}
        </p>
      ) : doctor === null ? (
        <p className="mt-1.5 text-2xs leading-relaxed text-muted-foreground">
          检测 ffmpeg 版本、可用的软件/硬件编码器与滤镜；以一次真实单帧编码为准。
        </p>
      ) : (
        <div className="mt-2 space-y-2 text-2xs">
          <div className="flex items-baseline justify-between gap-3">
            <span className="shrink-0 text-muted-foreground">版本</span>
            <span className="min-w-0 truncate font-mono text-foreground">
              {doctor.ffmpeg.version ?? '版本未知'}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="shrink-0 text-muted-foreground">路径</span>
            <span className="min-w-0 truncate font-mono text-foreground" title={doctor.ffmpeg.path}>
              {doctor.ffmpeg.path}
            </span>
          </div>
          <div>
            <p className="text-muted-foreground">可用编码器</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {verified.length === 0 ? (
                <span className="text-muted-foreground">无</span>
              ) : (
                verified.map((row) => (
                  <span
                    key={row.name}
                    className="rounded border bg-card px-1.5 py-px font-mono text-2xs text-foreground"
                    title={`${row.codec} · ${row.hwaccel}`}
                  >
                    {row.name}
                  </span>
                ))
              )}
            </div>
          </div>
          {failed.length > 0 ? (
            <div>
              <p className="text-muted-foreground">未通过（本机不可用）</p>
              <div className="mt-1 flex flex-wrap gap-1">
                {failed.map((row) => (
                  <span
                    key={row.name}
                    className="rounded border border-border/60 bg-muted px-1.5 py-px font-mono text-2xs text-muted-foreground line-through decoration-muted-foreground/50"
                    title={row.error ?? '单帧编码验证未通过'}
                  >
                    {row.name}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          <div>
            <p className="text-muted-foreground">硬件加速</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {doctor.hwaccels.length === 0 ? (
                <span className="text-muted-foreground">无</span>
              ) : (
                doctor.hwaccels.map((name) => (
                  <span
                    key={name}
                    className="rounded border bg-card px-1.5 py-px font-mono text-2xs text-foreground"
                  >
                    {name}
                  </span>
                ))
              )}
            </div>
          </div>
          <p className="text-muted-foreground">
            {doctor.cached ? '缓存结果' : '刚检测'} · {formatStamp(doctor.verified_at)}
          </p>
        </div>
      )}
    </div>
  );
}

function installLabel(state: FfmpegInstallState | null, missing: boolean): string {
  if (state === null || state.stage === 'idle') {
    return missing ? '安装约 100–150 MB；下载后校验 sha256，再原子写入数据目录' : '';
  }
  switch (state.stage) {
    case 'downloading':
      return `下载中 ${state.percent ?? 0}%`;
    case 'verifying':
      return '校验 sha256…';
    case 'extracting':
      return '解压并写入数据目录…';
    case 'done':
      return state.version === null ? '已安装' : `已安装 ${state.version}`;
    case 'error':
      return '上次获取失败，可重试';
    default:
      return '';
  }
}

function formatStamp(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false });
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
