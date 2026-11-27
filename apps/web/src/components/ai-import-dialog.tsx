import { expandParams } from '@ffbeacon/contract';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  diffExpanded,
  draftToInput,
  type ParamDiff,
  type ParamsDraft,
  type Provenance,
  parseSuggestionText,
  type SuggestionResult,
} from '../lib/paramsDraft';

interface AiImportDialogProps {
  base: ParamsDraft;
  onClose: () => void;
  onApply: (draft: ParamsDraft, provenance: Provenance, changedCount: number) => void;
}

const PLACEHOLDER = `{"video":{"codec":"hevc","quality":28,"resolution":"1080p"},"audio":{"mode":"encode","codec":"aac","bitrate":192000}}`;

/**
 * Pasted AI / CLI suggestion -> validated draft overlay. The dialog never
 * applies on parse; the user sees the field diff first.
 */
export function AiImportDialog({ base, onClose, onApply }: AiImportDialogProps) {
  const [text, setText] = useState('');
  const [result, setResult] = useState<SuggestionResult | null>(null);
  const [diff, setDiff] = useState<ParamDiff[]>([]);
  const [currentBroken, setCurrentBroken] = useState(false);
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
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const compare = (): void => {
    const parsed = parseSuggestionText(text, base);
    setResult(parsed);
    if (!parsed.ok) {
      setDiff([]);
      return;
    }
    const current = expandParams(draftToInput(base));
    setCurrentBroken(!current.ok);
    setDiff(diffExpanded(current.ok ? current.params : null, parsed.suggestion.expanded));
  };

  const apply = (): void => {
    if (result?.ok !== true) {
      return;
    }
    onApply(result.suggestion.draft, result.suggestion.provenance, diff.length);
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4">
      <button
        type="button"
        aria-label="关闭导入建议"
        className="fade-in absolute inset-0 cursor-default bg-[rgba(31,35,40,0.4)] backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="导入 AI 建议"
        tabIndex={-1}
        className="fade-in relative flex max-h-[min(720px,88vh)] w-[min(680px,100%)] flex-col overflow-hidden rounded-2xl border border-[color:var(--line-strong)] bg-[var(--surface)] shadow-[0_24px_70px_-30px_rgba(31,35,40,0.45)] outline-none"
      >
        <header className="flex items-start justify-between gap-4 border-b border-[color:var(--line)] px-5 py-4">
          <div>
            <p className="micro">IMPORT</p>
            <h2 className="mt-1 text-[16px] font-semibold tracking-tight">导入 AI 建议</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted-2)]">
              粘贴 params JSON（完整请求体也可以）。先对比，不确认不会改动当前参数。
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label="关闭导入建议" onClick={onClose}>
            <CloseIcon />
          </Button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <textarea
            aria-label="AI 建议 JSON"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setResult(null);
              setDiff([]);
            }}
            placeholder={PLACEHOLDER}
            spellCheck={false}
            className="input-field h-40 resize-none font-mono text-[12px] leading-relaxed whitespace-pre"
          />

          <div className="mt-3 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={compare}
              disabled={text.trim() === ''}
              className="text-[12.5px] font-medium text-[var(--signal-text)] disabled:cursor-not-allowed disabled:text-[var(--faint)]"
            >
              校验并对比
            </button>
            {result?.ok === true ? (
              <span className="text-[11.5px] text-[var(--faint)]">
                {result.suggestion.source === 'expanded' ? '识别为展开参数' : '识别为输入参数'}
                {diff.length > 0 ? ` · 将改动 ${diff.length} 项` : ' · 与当前一致'}
              </span>
            ) : null}
          </div>

          {result !== null && result.ok === false ? (
            <div className="mt-4 rounded-xl border border-[color:rgba(207,34,46,0.25)] bg-[rgba(207,34,46,0.06)] px-4 py-3">
              <p className="text-[13px] font-medium text-[var(--danger)]">{result.message}</p>
              {result.hint ? (
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--muted-2)]">
                  {result.hint}
                </p>
              ) : null}
              {result.fields.length > 0 ? (
                <ul className="mt-1.5 space-y-0.5 font-mono text-[11.5px] leading-relaxed text-[var(--muted-2)]">
                  {result.fields.map((issue) => (
                    <li key={`${issue.field}:${issue.reason}`}>
                      {issue.field}: {issue.reason}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {result?.ok === true && diff.length > 0 ? (
            <div className="mt-4 overflow-hidden rounded-xl border border-[color:var(--line)]">
              {currentBroken ? (
                <p className="border-b border-[color:var(--line)] bg-[var(--subtle)] px-4 py-2 text-[11.5px] text-[var(--faint)]">
                  当前表单参数不完整，对比以建议值为准。
                </p>
              ) : null}
              <ul className="divide-y divide-[color:var(--line)]">
                {diff.map((item) => (
                  <li key={item.key} className="flex items-baseline gap-3 px-4 py-2">
                    <span className="w-20 shrink-0 text-[12px] text-[var(--faint)]">
                      {item.label}
                    </span>
                    <span className="min-w-0 flex-1 font-mono text-[12px]">
                      <span className="text-[var(--faint)] line-through">{item.from}</span>
                      <span className="mx-2 text-[var(--faint)]">→</span>
                      <span className="text-[var(--fg)]">{item.to}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {result?.ok === true && diff.length === 0 ? (
            <p className="mt-4 text-[12.5px] text-[var(--muted-2)]">
              建议与当前参数一致，无需应用。
            </p>
          ) : null}
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-[color:var(--line)] px-5 py-3.5">
          <Button variant="ghost" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button size="sm" disabled={result?.ok !== true || diff.length === 0} onClick={apply}>
            应用 {diff.length > 0 ? `${diff.length} 项` : '建议'}
          </Button>
        </footer>
      </div>
    </div>
  );
}

function CloseIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
