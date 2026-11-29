import type { TmpCleanupMode } from '@ffbeacon/contract';
import { useEffect, useState } from 'react';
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
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { type ApiError, fetchTmpUsage } from '../lib/api';
import { formatBytes } from './source-panel';

interface CleanupDialogProps {
  cleaning: boolean;
  error: ApiError | null;
  onClose: () => void;
  onConfirm: (mode: TmpCleanupMode) => void;
}

const SCOPES: { mode: TmpCleanupMode; title: string; detail: string }[] = [
  {
    mode: 'retention',
    title: '过期产物',
    detail: '每个分组保留最新一次完成的结果；固定产物、草稿引用、排队与运行中的产物始终保留。',
  },
  {
    mode: 'all',
    title: '全部产物',
    detail: '只保留固定产物、草稿引用、排队与运行中的产物，其余全部删除。',
  },
];

/** Scope picker before the manual temp sweep; deleting never touches pinned files. */
export function CleanupDialog({ cleaning, error, onClose, onConfirm }: CleanupDialogProps) {
  const [mode, setMode] = useState<TmpCleanupMode>('retention');
  const [usage, setUsage] = useState<{ used_bytes: number; limit_bytes: number } | null>(null);

  useEffect(() => {
    let live = true;
    void fetchTmpUsage()
      .then((data) => {
        if (live) {
          setUsage(data);
        }
      })
      .catch(() => {
        // A missing footprint only hides one line; the sweep still works.
      });
    return () => {
      live = false;
    };
  }, []);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !cleaning) {
          onClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={!cleaning}
        className="w-[min(460px,100%)] gap-0 p-0 sm:max-w-[460px]"
      >
        <DialogHeader className="gap-0 border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="mt-1 text-base font-semibold tracking-tight">
            清理临时产物
          </DialogTitle>
          <DialogDescription className="mt-1 text-meta leading-relaxed text-muted-foreground">
            删除符合范围的 trial 临时文件，删除后需要重新试编码生成；已固定的产物不会被清理。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 px-5 py-4">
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
          <p className="text-2xs text-muted-foreground">
            当前临时占用{' '}
            {usage === null
              ? '读取中…'
              : `${formatBytes(usage.used_bytes)} / 上限 ${formatBytes(usage.limit_bytes)}`}
          </p>
          <RadioGroup
            value={mode}
            onValueChange={(value) => setMode(value as TmpCleanupMode)}
            disabled={cleaning}
            aria-label="清理范围"
            className="gap-2"
          >
            {SCOPES.map((scope) => (
              <label
                key={scope.mode}
                htmlFor={`cleanup-${scope.mode}`}
                className={`flex w-full items-start gap-2.5 rounded-xl border px-4 py-3 transition-colors ${
                  cleaning ? 'cursor-default opacity-60' : 'cursor-pointer'
                } ${
                  mode === scope.mode
                    ? 'border-border bg-muted/40'
                    : 'border-border hover:bg-accent'
                }`}
              >
                <RadioGroupItem
                  id={`cleanup-${scope.mode}`}
                  value={scope.mode}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block text-body-sm font-medium text-foreground">
                    {scope.title}
                  </span>
                  <span className="mt-1 block text-meta leading-relaxed text-muted-foreground">
                    {scope.detail}
                  </span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </div>

        <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t border-border bg-muted/40 px-5 py-3.5">
          <Button variant="ghost" size="sm" disabled={cleaning} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={cleaning}
            onClick={() => onConfirm(mode)}
          >
            {cleaning ? '清理中…' : '确认清理'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
