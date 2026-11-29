import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';

export interface Step {
  id: string;
  label: string;
  hint?: string;
  state: 'done' | 'active' | 'todo';
}

/**
 * Three-step orientation for the create page (docs/design.md §7.1). It is
 * navigation, not a wizard: every step stays on the page and a click scrolls
 * to its section, so nothing blocks editing out of order.
 */
export function StepRail({ steps }: { steps: readonly Step[] }) {
  return (
    <nav aria-label="新建步骤">
      <ol className="flex flex-wrap items-center gap-y-2">
        {steps.map((step, index) => (
          <li key={step.id} className="flex items-center">
            <button
              type="button"
              className={cn(
                'flex items-center gap-2 rounded-full border px-2.5 py-1 text-meta outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                step.state === 'done'
                  ? 'border-success/30 bg-success/10 text-success'
                  : step.state === 'active'
                    ? 'border-brand/40 bg-brand/10 text-brand'
                    : 'border-border bg-card text-muted-foreground hover:text-foreground',
              )}
              aria-current={step.state === 'active' ? 'step' : undefined}
              onClick={() => {
                document.getElementById(step.id)?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'start',
                });
              }}
            >
              <span
                className={cn(
                  'grid size-5 shrink-0 place-items-center rounded-full border font-mono text-2xs',
                  step.state === 'done'
                    ? 'border-success/40'
                    : step.state === 'active'
                      ? 'border-brand/40'
                      : 'border-border',
                )}
                aria-hidden="true"
              >
                {step.state === 'done' ? <Check className="size-3" /> : index + 1}
              </span>
              <span className="font-medium">{step.label}</span>
              {step.hint ? <span className="text-2xs opacity-80">{step.hint}</span> : null}
            </button>
            {index < steps.length - 1 ? (
              <span className="mx-2 hidden h-px w-6 bg-border sm:block" aria-hidden="true" />
            ) : null}
          </li>
        ))}
      </ol>
    </nav>
  );
}
