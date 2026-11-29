import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/cn';

/**
 * Workbench panel: one titled card on the canvas. Sections are the unit of
 * layout everywhere — the shell never draws its own card styles.
 */
export function Panel({
  id,
  title,
  description,
  actions,
  children,
  className,
  headerClassName,
  bodyClassName,
}: {
  id?: string;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  headerClassName?: string;
  bodyClassName?: string;
}) {
  return (
    <section
      id={id}
      className={cn('scroll-mt-24 overflow-hidden rounded-xl border bg-card', className)}
    >
      {title !== undefined || actions !== undefined ? (
        <header
          className={cn(
            'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-5 py-3',
            headerClassName,
          )}
        >
          <div className="min-w-0">
            <h2 className="truncate text-body font-semibold tracking-tight">{title}</h2>
            {description ? (
              <p className="mt-0.5 text-meta leading-relaxed text-muted-foreground">
                {description}
              </p>
            ) : null}
          </div>
          {actions ? (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{actions}</div>
          ) : null}
        </header>
      ) : null}
      <div className={cn('px-5 py-4', bodyClassName)}>{children}</div>
    </section>
  );
}

export function Field({
  label,
  value,
  mono = true,
  tone = 'default',
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  tone?: 'default' | 'muted' | 'danger';
}) {
  const valueTone =
    tone === 'danger'
      ? 'text-destructive'
      : tone === 'muted'
        ? 'text-muted-foreground'
        : 'text-foreground';
  return (
    <div className="flex items-baseline justify-between gap-6 border-b py-2 last:border-0">
      <dt className="shrink-0 text-meta text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          'min-w-0 break-words text-right text-body-sm leading-relaxed',
          mono && 'font-mono',
          valueTone,
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export type PillTone = 'ok' | 'warn' | 'idle' | 'danger' | 'live' | 'attention';

const PILL_TONE: Record<PillTone, string> = {
  ok: 'border-success/30 bg-success/10 text-success',
  warn: 'border-warning/30 bg-warning/10 text-warning',
  idle: 'border-border bg-muted text-muted-foreground',
  danger: 'border-destructive/30 bg-destructive/10 text-destructive',
  live: 'border-brand/35 bg-brand/10 text-brand',
  attention: 'border-attention/30 bg-attention/10 text-attention',
};

export function Pill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return (
    <Badge
      variant="outline"
      className={cn('gap-1.5 rounded-full px-2 py-0.5 text-2xs font-medium', PILL_TONE[tone])}
    >
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {children}
    </Badge>
  );
}

/**
 * Shared empty state: icon, one-line title, one honest hint and (when the
 * situation allows) the next action. Used wherever "nothing here" should lead
 * somewhere instead of ending the page.
 */
export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-5 py-14 text-center">
      {icon ? (
        <span className="grid size-10 place-items-center rounded-full border bg-muted text-muted-foreground">
          {icon}
        </span>
      ) : null}
      <p className={cn('text-body font-medium', icon && 'mt-3')}>{title}</p>
      {hint ? (
        <p className="mt-1 max-w-[380px] text-meta leading-relaxed text-muted-foreground">{hint}</p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

const DOT_TONE = {
  live: 'bg-brand',
  ok: 'bg-success',
  warn: 'bg-warning',
  attention: 'bg-attention',
  danger: 'bg-destructive',
  idle: 'bg-muted-foreground/50',
} as const;

export type DotTone = keyof typeof DOT_TONE;

export function Dot({ tone = 'idle', className }: { tone?: DotTone; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('inline-block size-[7px] shrink-0 rounded-full', DOT_TONE[tone], className)}
    />
  );
}

/** Static product mark: a beacon core inside two fixed rings. */
export function BeaconMark({
  label,
  hint,
  compact = false,
}: {
  label?: string;
  hint?: string;
  compact?: boolean;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 text-center">
      <div className={cn('beacon', compact ? 'size-20' : 'size-28')}>
        <span className="beacon-ring inset-0" />
        <span className="beacon-ring inset-[24%] opacity-50" />
        <span className="beacon-core size-2.5" />
      </div>
      {label ? <p className="text-body font-medium text-foreground">{label}</p> : null}
      {hint ? (
        <p className="max-w-[340px] text-body-sm leading-relaxed text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
