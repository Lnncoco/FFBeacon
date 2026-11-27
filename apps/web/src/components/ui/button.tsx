import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { Slot } from 'radix-ui';
import type * as React from 'react';

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground font-medium shadow-[0_1px_2px_rgba(31,35,40,0.14)] hover:bg-[color-mix(in_oklch,var(--primary),black_8%)] disabled:border-[color:var(--line)] disabled:bg-[color:var(--subtle)] disabled:text-[var(--faint)] disabled:shadow-none',
        outline:
          'border-[color:var(--line-strong)] bg-[color:var(--surface)] text-[var(--fg)] hover:bg-[color:var(--subtle)] aria-expanded:bg-[color:var(--subtle)] disabled:opacity-50',
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-[#e0e5ea] aria-expanded:bg-secondary disabled:opacity-50',
        ghost:
          'text-[var(--muted-2)] hover:bg-[rgba(31,35,40,0.06)] hover:text-[var(--fg)] aria-expanded:bg-[rgba(31,35,40,0.06)] disabled:opacity-50',
        destructive:
          'border-[color:rgba(207,34,46,0.3)] bg-[rgba(207,34,46,0.06)] text-[var(--danger)] hover:bg-[rgba(207,34,46,0.11)] focus-visible:border-[color:rgba(207,34,46,0.4)] focus-visible:ring-[rgba(207,34,46,0.18)] disabled:opacity-50',
        link: 'text-[var(--signal-text)] underline-offset-4 hover:underline disabled:opacity-50',
      },
      size: {
        default:
          'h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: 'h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        icon: 'size-8',
        'icon-xs':
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        'icon-sm':
          'size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg',
        'icon-lg': 'size-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
