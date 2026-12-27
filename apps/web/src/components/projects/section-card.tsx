import * as React from 'react';
import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export function SectionCard({
  title,
  description,
  children,
  className,
  actions,
  collapsible = false,
  defaultOpen = true,
  badge,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  actions?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  badge?: ReactNode;
}) {
  const [open, setOpen] = React.useState(defaultOpen);

  if (!collapsible) {
    return (
      <section className={cn('rounded-lg border border-line bg-panel/70', className)}>
        <div className="flex items-start justify-between gap-4 border-b border-line/70 px-4 py-3.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[12.5px] font-medium text-ink">{title}</h3>
              {badge}
            </div>
            {description ? (
              <p className="mt-0.5 max-w-xl text-[10.5px] leading-[1.65] text-subtle">
                {description}
              </p>
            ) : null}
          </div>
          {actions}
        </div>
        <div className="space-y-4 p-4">{children}</div>
      </section>
    );
  }

  return (
    <section
      className={cn(
        'overflow-hidden rounded-lg border transition-colors',
        open ? 'border-line-strong bg-panel/80' : 'border-line bg-panel/50 hover:border-line-strong/80',
        className,
      )}
    >
      <div
        className={cn(
          'flex items-center justify-between gap-3 px-4 py-3',
          open && 'border-b border-line/70 bg-white/[0.015]',
        )}
      >
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
        >
          <ChevronDown
            className={cn(
              'h-4 w-4 shrink-0 text-subtle transition-transform duration-150',
              !open && '-rotate-90',
            )}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[12.5px] font-medium text-ink">{title}</h3>
              {badge}
            </div>
            {open && description ? (
              <p className="mt-0.5 max-w-2xl text-[10.5px] leading-[1.6] text-subtle">
                {description}
              </p>
            ) : null}
          </div>
        </button>
        {actions ? (
          <div className="shrink-0" onClick={(event) => event.stopPropagation()}>
            {actions}
          </div>
        ) : null}
      </div>
      {open ? <div className="space-y-4 bg-[#0b0d10]/40 p-4">{children}</div> : null}
    </section>
  );
}
