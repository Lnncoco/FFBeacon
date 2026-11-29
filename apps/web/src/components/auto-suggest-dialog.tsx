import type { SuggestData, SuggestReasonCode } from '@ffbeacon/contract';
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
import type { ApiError } from '../lib/api';
import { formatBytes, formatDuration } from '../lib/format';
import { describeExpanded } from '../lib/paramsSummary';
import { Dot } from './layout';

const TIER_LABEL: Record<SuggestData['tiers'][number]['tier'], string> = {
  quality: '画质优先',
  balanced: '均衡',
  small: '体积优先',
};

/** UI mapping of the controlled reason vocabulary (docs/design.md §7). */
const REASON_LABEL: Record<SuggestReasonCode, string> = {
  crf_quality: '保留接近源片的细节，优先画质。',
  balanced_default: '体积与画质折中，适合当作默认选择。',
  size_tradeoff: '牺牲部分细节，换取明显更小的体积。',
  target_size: '两遍编码按目标体积分配码率，误差约 ±5%。',
};

interface AutoSuggestDialogProps {
  suggest: SuggestData;
  name: string;
  creating: boolean;
  error: ApiError | null;
  onClose: () => void;
  onConfirm: () => void;
}

/**
 * The `trial --auto` gate: suggest's tiers with honest estimates, one trial
 * each after confirmation (docs/spec.md §5.2). Sizes and times are
 * approximations and always labelled as such. A failed create keeps the sheet
 * open with the error inline so the user can retry without regenerating.
 */
export function AutoSuggestDialog({
  suggest,
  name,
  creating,
  error,
  onClose,
  onConfirm,
}: AutoSuggestDialogProps) {
  const target = suggest.target_size_mb;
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
            自动三档 · {name}
          </DialogTitle>
          <DialogDescription className="mt-1 text-meta leading-relaxed text-muted-foreground">
            {target === null
              ? '按源特征给出三档候选，确认后每档创建一个试编码任务。'
              : `按目标体积 ${target} MB 给出两遍编码候选，确认后每档创建一个试编码任务。`}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error !== null ? (
            <Alert variant="destructive">
              <AlertTitle>{error.message}</AlertTitle>
              <AlertDescription className="break-all">{error.hint}</AlertDescription>
            </Alert>
          ) : null}
          {suggest.tiers.map((tier, index) => (
            <section
              key={tier.tier}
              className="rounded-xl border border-border bg-muted/40 px-4 py-3"
            >
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="flex items-center gap-2 text-body-sm font-medium text-foreground">
                  <Dot tone={index === 1 ? 'ok' : 'live'} />
                  {TIER_LABEL[tier.tier]}
                </h3>
                <span className="shrink-0 font-mono text-meta text-muted-foreground">
                  {tier.estimated_output_mb === null
                    ? '体积未知'
                    : `约 ${formatBytes(tier.estimated_output_mb * 1024 * 1024)}`}
                  {tier.estimated_seconds === null
                    ? ''
                    : ` · 约 ${formatDuration(tier.estimated_seconds * 1000)}`}
                </span>
              </div>
              <dl className="mt-2 grid grid-cols-[56px_minmax(0,1fr)] gap-x-3 gap-y-1">
                {describeExpanded(tier.params).map((row) => (
                  <div key={row.label} className="contents">
                    <dt className="text-meta text-muted-foreground">{row.label}</dt>
                    <dd className="min-w-0 break-all font-mono text-meta text-foreground">
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
              <p
                className="mt-2 text-meta leading-relaxed text-muted-foreground"
                title={tier.reason}
              >
                {REASON_LABEL[tier.reason_code] ?? tier.reason}
                {tier.reason.includes('HDR') ? ' HDR 源将自动 tonemap 到 SDR。' : ''}
              </p>
            </section>
          ))}
          <p className="text-2xs leading-relaxed text-muted-foreground">
            体积与耗时为估算值，实际结果随画面复杂度变化；相同参数重复创建会复用已完成的结果。
          </p>
        </div>

        <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end gap-2 rounded-b-xl border-t border-border bg-muted/40 px-5 py-3.5">
          <Button variant="ghost" size="sm" disabled={creating} onClick={onClose}>
            返回
          </Button>
          <Button size="sm" disabled={creating} onClick={onConfirm}>
            {creating
              ? '创建中…'
              : error !== null
                ? `重试创建 ${suggest.tiers.length} 个试编码`
                : `确认创建 ${suggest.tiers.length} 个试编码`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
