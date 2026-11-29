import { expandParams } from '@ffbeacon/contract';
import { useState } from 'react';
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
import { Textarea } from '@/components/ui/textarea';
import { issueText } from '../lib/fieldIssues';
import {
  draftToInput,
  type ParamsDraft,
  type Provenance,
  parseSuggestionText,
  type SuggestionResult,
} from '../lib/paramsDraft';
import { diffExpanded, type ParamDiff } from '../lib/paramsSummary';

interface AiImportDialogProps {
  base: ParamsDraft;
  onClose: () => void;
  onApply: (draft: ParamsDraft, provenance: Provenance, changedCount: number) => void;
}

const SAMPLE = `{
  "video": { "codec": "hevc", "quality": 28, "resolution": "1080p" },
  "audio": { "mode": "encode", "codec": "aac", "bitrate": 192000 },
  "container": "mp4"
}`;

const PLACEHOLDER =
  '{"video":{"codec":"hevc","quality":28,"resolution":"1080p"},"audio":{"mode":"encode","codec":"aac","bitrate":192000}}';

/**
 * Pasted AI / CLI suggestion -> validated draft overlay. The dialog never
 * applies on parse; the user sees the field diff first.
 */
export function AiImportDialog({ base, onClose, onApply }: AiImportDialogProps) {
  const [text, setText] = useState('');
  const [result, setResult] = useState<SuggestionResult | null>(null);
  const [diff, setDiff] = useState<ParamDiff[]>([]);
  const [currentBroken, setCurrentBroken] = useState(false);

  const compare = (): void => {
    const parsed = parseSuggestionText(text, base);
    setResult(parsed);
    if (!parsed.ok) {
      setDiff([]);
      return;
    }
    const current = expandParams(draftToInput(base));
    // Apply overlays the suggestion draft onto the base, so the diff must use
    // that exact draft; diffing the standalone expansion would promise values
    // the request never sends (e.g. a residual target-size mode).
    const applied = expandParams(draftToInput(parsed.suggestion.draft));
    setCurrentBroken(!current.ok);
    const next = applied.ok ? applied.params : parsed.suggestion.expanded;
    setDiff(diffExpanded(current.ok ? current.params : null, next));
  };

  const apply = (): void => {
    if (result?.ok !== true) {
      return;
    }
    onApply(result.suggestion.draft, result.suggestion.provenance, diff.length);
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="flex max-h-[min(720px,88vh)] w-[min(680px,100%)] flex-col gap-0 p-0 sm:max-w-[680px]">
        <DialogHeader className="gap-0 border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="mt-1 text-base font-semibold tracking-tight">
            导入 AI 建议
          </DialogTitle>
          <DialogDescription className="mt-1 text-meta leading-relaxed text-muted-foreground">
            粘贴 params JSON（完整请求体也可以）。先对比，不确认不会改动当前参数。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <Textarea
            aria-label="AI 建议 JSON"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setResult(null);
              setDiff([]);
            }}
            placeholder={PLACEHOLDER}
            spellCheck={false}
            className="h-40 resize-none font-mono text-meta leading-relaxed whitespace-pre"
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                setText(SAMPLE);
                setResult(null);
                setDiff([]);
              }}
            >
              插入示例
            </Button>
            <Button
              variant="outline"
              size="xs"
              title="把当前编辑器里的参数填进来，改几项再校验"
              onClick={() => {
                setText(JSON.stringify(draftToInput(base), null, 2));
                setResult(null);
                setDiff([]);
              }}
            >
              填入当前参数
            </Button>
            <span className="text-2xs text-muted-foreground">字段用契约名；不确定就先插入示例</span>
          </div>

          <div className="flex items-center justify-between gap-3">
            <Button variant="link" size="sm" onClick={compare} disabled={text.trim() === ''}>
              校验并对比
            </Button>
            {result?.ok === true ? (
              <span className="text-meta text-muted-foreground">
                {result.suggestion.source === 'expanded' ? '识别为展开参数' : '识别为输入参数'}
                {diff.length > 0 ? ` · 将改动 ${diff.length} 项` : ' · 与当前一致'}
              </span>
            ) : null}
          </div>

          {result !== null && result.ok === false ? (
            <Alert
              variant="destructive"
              className="border-destructive/30 bg-destructive/10 text-destructive"
            >
              <AlertTitle>{result.message}</AlertTitle>
              {result.hint ? (
                <AlertDescription className="break-all text-muted-foreground">
                  {result.hint}
                </AlertDescription>
              ) : null}
              {result.fields.length > 0 ? (
                <ul className="mt-1 space-y-0.5 text-meta leading-relaxed text-muted-foreground">
                  {result.fields.map((issue) => (
                    <li
                      key={`${issue.field}:${issue.reason}`}
                      title={`${issue.field}: ${issue.reason}`}
                    >
                      {issueText(issue.field, issue.reason)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </Alert>
          ) : null}

          {result?.ok === true && diff.length > 0 ? (
            <div className="overflow-hidden rounded-xl border border-border">
              {currentBroken ? (
                <p className="border-b border-border bg-muted/40 px-4 py-2 text-meta text-muted-foreground">
                  当前表单参数不完整，对比以建议值为准。
                </p>
              ) : null}
              <ul className="divide-y divide-border">
                {diff.map((item) => (
                  <li key={item.key} className="flex items-baseline gap-3 px-4 py-2">
                    <span className="w-20 shrink-0 text-meta text-muted-foreground">
                      {item.label}
                    </span>
                    <span className="min-w-0 flex-1 font-mono text-meta">
                      <span className="text-muted-foreground line-through">{item.from}</span>
                      <span className="mx-2 text-muted-foreground">→</span>
                      <span className="text-foreground">{item.to}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {result?.ok === true && diff.length === 0 ? (
            <p className="text-body-sm text-muted-foreground">建议与当前参数一致，无需应用。</p>
          ) : null}
        </div>

        <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t border-border bg-muted/40 px-5 py-3.5">
          <Button variant="ghost" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button size="sm" disabled={result?.ok !== true || diff.length === 0} onClick={apply}>
            {result?.ok !== true
              ? '先校验'
              : diff.length === 0
                ? '无需应用'
                : `应用 ${diff.length} 项`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
