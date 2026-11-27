import type { TmpCleanupMode } from '@ffbeacon/contract';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

interface CleanupDialogProps {
  cleaning: boolean;
  onClose: () => void;
  onConfirm: (mode: TmpCleanupMode) => void;
}

const SCOPES: { mode: TmpCleanupMode; title: string; detail: string }[] = [
  {
    mode: 'retention',
    title: '过期产物',
    detail: '每个分组保留最新一次完成的结果；草稿引用、排队与运行中的产物不动。',
  },
  {
    mode: 'all',
    title: '全部产物',
    detail: '只保留草稿引用、排队与运行中的产物，其余全部删除。',
  },
];

/** Scope picker before the manual temp sweep; deleting never touches pinned files. */
export function CleanupDialog({ cleaning, onClose, onConfirm }: CleanupDialogProps) {
  const [mode, setMode] = useState<TmpCleanupMode>('retention');
  const panelRef = useRef<HTMLDivElement | null>(null);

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
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !cleaning) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cleaning, onClose]);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4">
      <button
        type="button"
        aria-label="关闭清理确认"
        className="fade-in absolute inset-0 cursor-default bg-[rgba(31,35,40,0.4)] backdrop-blur-[2px]"
        onClick={cleaning ? undefined : onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="清理临时产物"
        tabIndex={-1}
        className="fade-in relative flex w-[min(460px,100%)] flex-col overflow-hidden rounded-2xl border border-[color:var(--line-strong)] bg-[var(--surface)] shadow-[0_24px_70px_-30px_rgba(31,35,40,0.45)] outline-none"
      >
        <header className="border-b border-[color:var(--line)] px-5 py-4">
          <p className="micro">CLEANUP · TEMP</p>
          <h2 className="mt-1 text-[16px] font-semibold tracking-tight">清理临时产物</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted-2)]">
            删除符合范围的 trial 临时文件，删除后需要重新试编码生成。
          </p>
        </header>

        <div className="space-y-2 px-5 py-4" role="radiogroup" aria-label="清理范围">
          {SCOPES.map((scope) => {
            const checked = mode === scope.mode;
            return (
              <label
                key={scope.mode}
                className={`flex w-full items-start gap-2.5 rounded-xl border px-4 py-3 transition-colors ${
                  cleaning ? 'cursor-default opacity-60' : 'cursor-pointer'
                } ${
                  checked
                    ? 'border-[color:var(--line-strong)] bg-[color:var(--subtle)]'
                    : 'border-[color:var(--line)] hover:bg-[rgba(31,35,40,0.03)]'
                }`}
              >
                <input
                  type="radio"
                  name="cleanup-scope"
                  value={scope.mode}
                  checked={checked}
                  disabled={cleaning}
                  onChange={() => setMode(scope.mode)}
                  className="mt-0.5 size-3.5 shrink-0 accent-[color:var(--signal-text)]"
                />
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium text-[var(--fg)]">
                    {scope.title}
                  </span>
                  <span className="mt-1 block text-[12px] leading-relaxed text-[var(--muted-2)]">
                    {scope.detail}
                  </span>
                </span>
              </label>
            );
          })}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-[color:var(--line)] px-5 py-3.5">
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
        </footer>
      </div>
    </div>
  );
}
