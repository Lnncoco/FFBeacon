import type { ParamsInput, PresetSummary } from '@ffbeacon/contract';
import { useState } from 'react';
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
import { Textarea } from '@/components/ui/textarea';
import {
  type ApiError,
  apiFieldIssues,
  createPreset,
  deletePreset,
  toApiError,
  updatePreset,
} from '../lib/api';

interface PresetManagerDialogProps {
  presets: PresetSummary[];
  /** The editor's current parameters, used as the starting point for a new preset. */
  currentParams: ParamsInput;
  onClose: () => void;
  /** Re-reads the list after a write; the dialog keeps its own form state. */
  onChanged: () => void;
}

type Editor = { kind: 'create' } | { kind: 'edit'; preset: PresetSummary } | null;

/**
 * Human-only preset writes (interface.md §8): built-in seed rows are read-only,
 * custom rows can be renamed, retargeted and deleted. Params are stored as the
 * input object, so a future params-contract change re-validates them.
 */
export function PresetManagerDialog({
  presets,
  currentParams,
  onClose,
  onChanged,
}: PresetManagerDialogProps) {
  const [editor, setEditor] = useState<Editor>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [paramsText, setParamsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const startCreate = (): void => {
    setEditor({ kind: 'create' });
    setName('');
    setDescription('');
    setParamsText(JSON.stringify(currentParams, null, 2));
    setError(null);
    setLocalError(null);
  };

  const startEdit = (preset: PresetSummary): void => {
    setEditor({ kind: 'edit', preset });
    setName(preset.name);
    setDescription(preset.description);
    setParamsText(JSON.stringify(preset.params, null, 2));
    setError(null);
    setLocalError(null);
  };

  const save = async (): Promise<void> => {
    if (editor === null) {
      return;
    }
    let params: unknown;
    try {
      params = JSON.parse(paramsText);
    } catch {
      setLocalError('参数不是合法 JSON。');
      return;
    }
    setLocalError(null);
    setError(null);
    setSaving(true);
    try {
      if (editor.kind === 'create') {
        await createPreset({ name, description, params: params as ParamsInput });
      } else {
        await updatePreset(editor.preset.id, {
          name,
          description,
          params: params as ParamsInput,
        });
      }
      setEditor(null);
      toast.success(editor.kind === 'create' ? '预设已创建' : '预设已更新');
      onChanged();
    } catch (cause) {
      setError(toApiError(cause));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (preset: PresetSummary): Promise<void> => {
    setError(null);
    try {
      await deletePreset(preset.id);
      setConfirmId(null);
      if (editor?.kind === 'edit' && editor.preset.id === preset.id) {
        setEditor(null);
      }
      toast.success('预设已删除');
      onChanged();
    } catch (cause) {
      setError(toApiError(cause));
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
        className="flex max-h-[min(760px,calc(100vh-2rem))] w-[min(680px,100%)] flex-col gap-0 p-0 sm:max-w-[680px]"
      >
        <DialogHeader className="gap-0 border-b border-border px-5 py-4 pr-12 text-left">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <DialogTitle className="mt-1 text-base font-semibold tracking-tight">
                预设管理
              </DialogTitle>
              <DialogDescription className="mt-1 text-meta leading-relaxed text-muted-foreground">
                内置预设只读；自定义预设保存的是参数输入，套用时再展开校验。
              </DialogDescription>
            </div>
            <Button variant="outline" size="sm" onClick={startCreate}>
              以当前参数新建
            </Button>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <ul className="space-y-2">
            {presets.map((preset) => (
              <li
                key={preset.id}
                className="flex items-start justify-between gap-3 rounded-xl border border-border px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-body-sm font-medium text-foreground">
                    <span className="truncate font-mono">{preset.name}</span>
                    {preset.builtin ? (
                      <span className="shrink-0 text-2xs text-muted-foreground">内置</span>
                    ) : null}
                  </p>
                  <p className="mt-1 text-meta leading-relaxed text-muted-foreground">
                    {preset.description === '' ? '无描述' : preset.description}
                  </p>
                </div>
                {preset.builtin ? null : (
                  <div className="flex shrink-0 items-center gap-1">
                    {confirmId === preset.id ? (
                      <>
                        <Button variant="ghost" size="xs" onClick={() => setConfirmId(null)}>
                          取消
                        </Button>
                        <Button
                          variant="destructive"
                          size="xs"
                          disabled={saving}
                          onClick={() => void remove(preset)}
                        >
                          确认删除
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button variant="ghost" size="xs" onClick={() => startEdit(preset)}>
                          编辑
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            setConfirmId(preset.id);
                            setError(null);
                          }}
                        >
                          删除
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>

          {editor !== null ? (
            <form
              className="space-y-3 rounded-xl border border-border bg-muted/40 px-4 py-4"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-body-sm font-semibold">
                  {editor.kind === 'create' ? '新建预设' : `编辑 ${editor.preset.name}`}
                </p>
                <Button variant="ghost" size="xs" type="button" onClick={() => setEditor(null)}>
                  收起
                </Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="preset-name" className="text-meta text-muted-foreground">
                    名称
                  </Label>
                  <Input
                    id="preset-name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    className="h-9 font-mono text-meta"
                    placeholder="my-1080p"
                    spellCheck={false}
                  />
                  <p className="text-2xs text-muted-foreground">
                    名称不区分大小写，需唯一；套用时按名称匹配（如 My-1080P 等同 my-1080p）。
                  </p>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="preset-desc" className="text-meta text-muted-foreground">
                    描述
                  </Label>
                  <Input
                    id="preset-desc"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    className="h-9 text-meta"
                    placeholder="可选，一句话说明用途"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="preset-params" className="text-meta text-muted-foreground">
                  参数 JSON
                </Label>
                <Textarea
                  id="preset-params"
                  value={paramsText}
                  onChange={(event) => setParamsText(event.target.value)}
                  spellCheck={false}
                  className="h-48 resize-y font-mono text-meta leading-relaxed"
                />
              </div>
              {localError !== null ? (
                <p className="text-meta text-destructive">{localError}</p>
              ) : null}
              {error !== null ? (
                <Alert
                  variant="destructive"
                  className="border-destructive/30 bg-destructive/10 text-destructive"
                >
                  <AlertTitle>{presetErrorLabel(error)}</AlertTitle>
                  <AlertDescription className="break-all text-muted-foreground">
                    {error.hint}
                    {apiFieldIssues(error.details).length > 0 ? (
                      <ul className="mt-1 space-y-0.5 font-mono">
                        {apiFieldIssues(error.details).map((issue) => (
                          <li key={`${issue.field}:${issue.reason}`}>
                            {issue.field}: {issue.reason}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" type="button" onClick={() => setEditor(null)}>
                  取消
                </Button>
                <Button variant="default" size="sm" type="submit" disabled={saving}>
                  {saving ? '保存中…' : '保存'}
                </Button>
              </div>
            </form>
          ) : null}

          {editor === null && error !== null ? (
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
        </div>

        <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end rounded-b-xl border-t border-border bg-muted/40 px-5 py-3.5">
          <Button variant="ghost" size="sm" disabled={saving} onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function presetErrorLabel(error: ApiError): string {
  return apiFieldIssues(error.details).some(
    (issue) => issue.field === 'name' && issue.reason === 'already_exists',
  )
    ? '名称已被占用（不区分大小写）'
    : error.message;
}
