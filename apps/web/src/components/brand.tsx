import { cn } from '@/lib/utils';

export function BrandMark({ className }: { className?: string }) {
  return (
    <div className={cn('brand-mark', className)} aria-hidden>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none">
        <path
          d="M4 15.5V10a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v5.5"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
        <path d="M4 15.5h16M8.5 19h7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="12" cy="10" r="2" fill="currentColor" />
      </svg>
    </div>
  );
}

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark />
      {!compact ? (
        <div className="leading-none">
          <div className="text-[15px] font-semibold tracking-[-0.02em] text-ink">Server-manager</div>
          <div className="mt-1 text-[9px] uppercase tracking-[0.16em] text-subtle">
            Linux Control Plane
          </div>
        </div>
      ) : null}
    </div>
  );
}
