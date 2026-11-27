import { cn } from 'cn';
import type { ReactNode } from 'react';

/**
 * Workbench panel: a white sheet on the paper canvas, with a quiet header
 * (step number + English eyebrow + Chinese title) and a plain body.
 */
export function Card({
  index,
  label,
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
  id,
}: {
  index?: string;
  label?: string;
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  id?: string;
}) {
  return (
    <section id={id} className={cn('panel scroll-mt-24 overflow-hidden', className)}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[color:var(--line)] px-5 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          {index ? (
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-[color:var(--line)] bg-[color:var(--subtle)] font-mono text-[11px] text-[var(--faint)]">
              {index}
            </span>
          ) : null}
          <div className="min-w-0">
            {label ? <p className="micro leading-none">{label}</p> : null}
            <h2
              className={cn(
                'truncate text-[16px] font-semibold tracking-tight text-[var(--fg)]',
                label ? 'mt-1' : undefined,
              )}
            >
              {title}
            </h2>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {subtitle ? (
            <span className="text-[12.5px] text-[var(--muted-2)]">{subtitle}</span>
          ) : null}
          {actions}
        </div>
      </header>
      <div className={cn('px-5 py-5', bodyClassName)}>{children}</div>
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
      ? 'text-[var(--danger)]'
      : tone === 'muted'
        ? 'text-[var(--muted-2)]'
        : 'text-[var(--fg)]';
  return (
    <div className="flex items-baseline justify-between gap-6 border-b border-[color:var(--line)] py-2.5 last:border-0">
      <dt className="shrink-0 text-[12.5px] text-[var(--faint)]">{label}</dt>
      <dd
        className={cn(
          'min-w-0 break-words text-right text-[13px] leading-relaxed',
          mono && 'font-mono',
          valueTone,
        )}
      >
        {value}
      </dd>
    </div>
  );
}

export type PillTone = 'ok' | 'warn' | 'idle' | 'danger' | 'live';

export function Pill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return <span className={cn('pill', `pill--${tone}`)}>{children}</span>;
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
        <span className="beacon-ring inset-[24%] border-[color:var(--signal-halo-strong)]" />
        <span className="beacon-core size-2.5" />
      </div>
      {label ? <p className="text-[13.5px] font-medium text-[var(--fg)]">{label}</p> : null}
      {hint ? (
        <p className="max-w-[340px] text-[12.5px] leading-relaxed text-[var(--faint)]">{hint}</p>
      ) : null}
    </div>
  );
}

export function SkeletonCard({ title }: { title: string }) {
  return (
    <section className="panel overflow-hidden">
      <header className="border-b border-[color:var(--line)] px-5 py-3.5">
        <div className="text-[13px] text-[var(--muted-2)]">{title}</div>
      </header>
      <div className="space-y-3 px-5 py-5">
        <div className="h-3 w-3/5 animate-pulse rounded bg-[rgba(31,35,40,0.07)]" />
        <div className="h-3 w-4/5 animate-pulse rounded bg-[rgba(31,35,40,0.07)]" />
        <div className="h-3 w-2/5 animate-pulse rounded bg-[rgba(31,35,40,0.07)]" />
      </div>
    </section>
  );
}
