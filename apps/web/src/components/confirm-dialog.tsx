import type { TrialPreviewData } from '@ffbeacon/contract';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { type Provenance, provenanceCounts } from '../lib/paramsDraft';
import { describeExpanded } from '../lib/paramsSummary';
import { Dot } from './layout';

interface ConfirmDialogProps {
  names: string[];
  previews: TrialPreviewData[];
  provenance: Provenance;
  metrics: boolean;
  creating: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

/**
 * Last gate before enqueue: the expanded parameters, warnings and the exact
 * argv the runner will spawn. Compiles once per file, so per-source
 * compatibility problems already surfaced before this sheet opened.
 */
export function ConfirmDialog({
  names,
  previews,
  provenance,
  metrics,
  creating,
  onClose,
  onConfirm,
}: ConfirmDialogProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== undefined) {
        window.clearTimeout(copyTimer.current);
      }
    };
  }, []);

  const first = previews[0]?.items[0] ?? null;
  const summary = first === null ? [] : describeExpanded(first.params);
  const counts = provenanceCounts(provenance);
  const warnings = uniqueWarnings(previews);
  const argv = first?.argv ?? [];
  const argvText = argv.join(' ');
  const firstName = names[0] ?? '';
  const label = names.length > 1 ? `${firstName} 等 ${names.length} 个文件` : firstName;

  const copy = async (): Promise<void> => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(argvText);
    } catch {
      ok = false;
    }
    setCopyState(ok ? 'copied' : 'failed');
    if (copyTimer.current !== undefined) {
      window.clearTimeout(copyTimer.current);
    }
    copyTimer.current = window.setTimeout(() => setCopyState('idle'), 1500);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !creating) {
          onClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={!creating}
        className="flex max-h-[min(760px,90vh)] w-[min(680px,100%)] flex-col gap-0 p-0 sm:max-w-[680px]"
      >
        <DialogHeader className="gap-0 border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="mt-1 truncate text-base font-semibold tracking-tight">
            {label}
          </DialogTitle>
          <DialogDescription className="mt-1 text-meta text-muted-foreground">
            确认后将入队 {names.length} 个试编码任务，产物写入临时目录。
          </DialogDescription>
          {metrics ? (
            <p className="mt-1 text-2xs text-brand">
              已勾选：完成后测量 SSIM/PSNR，会比平时多花一些时间。
            </p>
          ) : null}
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <section>
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-body-sm font-medium text-muted-foreground">参数</h3>
              {counts.ai + counts.user > 0 ? (
                <span className="text-2xs text-muted-foreground">
                  {counts.ai > 0 ? `AI 建议 ${counts.ai} 项` : ''}
                  {counts.ai > 0 && counts.user > 0 ? ' · ' : ''}
                  {counts.user > 0 ? `你调整 ${counts.user} 项` : ''}
                </span>
              ) : null}
            </div>
            <dl className="mt-2 grid grid-cols-[56px_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border border-border bg-muted/40 px-4 py-3">
              {summary.map((row) => (
                <div key={row.label} className="contents">
                  <dt className="text-meta text-muted-foreground">{row.label}</dt>
                  <dd className="min-w-0 font-mono text-meta leading-relaxed text-foreground">
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          {warnings.length > 0 ? (
            <section>
              <h3 className="text-body-sm font-medium text-muted-foreground">提示</h3>
              <ul className="mt-2 space-y-1.5">
                {warnings.map((warning) => (
                  <li
                    key={`${warning.code}:${warning.message}`}
                    className="flex items-start gap-2.5 text-meta leading-relaxed text-muted-foreground"
                  >
                    <Dot tone="warn" className="mt-1.5" />
                    <span className="min-w-0">{warning.message}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-body-sm font-medium text-muted-foreground">
                {names.length > 1 ? '命令（以第一个文件为例）' : '命令'}
              </h3>
              <Button variant="ghost" size="xs" onClick={() => void copy()}>
                {copyState === 'copied'
                  ? '已复制'
                  : copyState === 'failed'
                    ? '复制失败'
                    : '复制命令'}
              </Button>
            </div>
            <pre className="terminal mt-2 max-h-44 overflow-auto px-3 py-2.5 break-all whitespace-pre-wrap">
              {argvText}
            </pre>
            <p className="mt-1.5 text-2xs leading-relaxed text-muted-foreground">
              最后一项是产物路径；入队时按任务 ID 生成，这里显示的是占位路径。
            </p>
          </section>

          {names.length > 1 ? (
            <section>
              <h3 className="text-body-sm font-medium text-muted-foreground">文件</h3>
              <p className="mt-1.5 break-all font-mono text-meta leading-relaxed text-muted-foreground">
                {names.join('　')}
              </p>
            </section>
          ) : null}
        </div>

        <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t border-border bg-muted/40 px-5 py-3.5">
          <Button variant="ghost" size="sm" disabled={creating} onClick={onClose}>
            返回修改
          </Button>
          <Button size="sm" disabled={creating} onClick={onConfirm}>
            {creating ? '创建中…' : `确认创建 ${names.length} 个任务`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function uniqueWarnings(previews: TrialPreviewData[]): { code: string; message: string }[] {
  const seen = new Set<string>();
  const warnings: { code: string; message: string }[] = [];
  for (const preview of previews) {
    for (const item of preview.items) {
      for (const warning of item.warnings) {
        const key = `${warning.code}:${warning.message}`;
        if (!seen.has(key)) {
          seen.add(key);
          warnings.push(warning);
        }
      }
    }
  }
  return warnings;
}
