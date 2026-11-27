import type { TrialPreviewData } from '@ffbeacon/contract';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { describeExpanded, type Provenance, provenanceCounts } from '../lib/paramsDraft';

interface ConfirmDialogProps {
  names: string[];
  previews: TrialPreviewData[];
  provenance: Provenance;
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
  creating,
  onClose,
  onConfirm,
}: ConfirmDialogProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const panelRef = useRef<HTMLDivElement | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);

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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !creating) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [creating, onClose]);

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
    <div className="fixed inset-0 z-50 grid place-items-center p-4">
      <button
        type="button"
        aria-label="关闭确认"
        className="fade-in absolute inset-0 cursor-default bg-[rgba(31,35,40,0.4)] backdrop-blur-[2px]"
        onClick={creating ? undefined : onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="确认试编码"
        tabIndex={-1}
        className="fade-in relative flex max-h-[min(760px,90vh)] w-[min(680px,100%)] flex-col overflow-hidden rounded-2xl border border-[color:var(--line-strong)] bg-[var(--surface)] shadow-[0_24px_70px_-30px_rgba(31,35,40,0.45)] outline-none"
      >
        <header className="flex items-start justify-between gap-4 border-b border-[color:var(--line)] px-5 py-4">
          <div className="min-w-0">
            <p className="micro">CONFIRM · TRIAL</p>
            <h2 className="mt-1 truncate text-[16px] font-semibold tracking-tight">{label}</h2>
            <p className="mt-1 text-[12px] text-[var(--muted-2)]">
              确认后将入队 {names.length} 个试编码任务，产物写入临时目录。
            </p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭确认"
            disabled={creating}
            onClick={onClose}
          >
            <CloseIcon />
          </Button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <section>
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-[12.5px] font-medium text-[var(--muted-2)]">参数</h3>
              {counts.ai + counts.user > 0 ? (
                <span className="text-[11px] text-[var(--faint)]">
                  {counts.ai > 0 ? `AI 建议 ${counts.ai} 项` : ''}
                  {counts.ai > 0 && counts.user > 0 ? ' · ' : ''}
                  {counts.user > 0 ? `你调整 ${counts.user} 项` : ''}
                </span>
              ) : null}
            </div>
            <dl className="mt-2 grid grid-cols-[56px_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border border-[color:var(--line)] bg-[color:var(--subtle)] px-4 py-3">
              {summary.map((row) => (
                <div key={row.label} className="contents">
                  <dt className="text-[12px] text-[var(--faint)]">{row.label}</dt>
                  <dd className="min-w-0 font-mono text-[12px] leading-relaxed text-[var(--fg)]">
                    {row.value}
                  </dd>
                </div>
              ))}
            </dl>
          </section>

          {warnings.length > 0 ? (
            <section>
              <h3 className="text-[12.5px] font-medium text-[var(--muted-2)]">提示</h3>
              <ul className="mt-2 space-y-1.5">
                {warnings.map((warning) => (
                  <li
                    key={`${warning.code}:${warning.message}`}
                    className="flex items-start gap-2.5 text-[12px] leading-relaxed text-[var(--muted-2)]"
                  >
                    <span className="dot dot--warn mt-1.5" />
                    <span className="min-w-0">{warning.message}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[12.5px] font-medium text-[var(--muted-2)]">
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
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--faint)]">
              最后一项是产物路径；入队时按任务 ID 生成，这里显示的是占位路径。
            </p>
          </section>

          {names.length > 1 ? (
            <section>
              <h3 className="text-[12.5px] font-medium text-[var(--muted-2)]">文件</h3>
              <p className="mt-1.5 break-all font-mono text-[11.5px] leading-relaxed text-[var(--faint)]">
                {names.join('　')}
              </p>
            </section>
          ) : null}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-[color:var(--line)] px-5 py-3.5">
          <Button variant="ghost" size="sm" disabled={creating} onClick={onClose}>
            返回修改
          </Button>
          <Button size="sm" disabled={creating} onClick={onConfirm}>
            {creating ? '创建中…' : `确认创建 ${names.length} 个任务`}
          </Button>
        </footer>
      </div>
    </div>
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

function CloseIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
