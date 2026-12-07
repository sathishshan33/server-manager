import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Folder, Loader2 } from 'lucide-react';
import type { DirectorySuggestion } from '@server-manager/shared';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

export function ExecutionDirectoryPicker({
  basePath,
  value,
  onChange,
  scope,
  className,
}: {
  basePath: string;
  value: string;
  onChange: (value: string) => void;
  scope: 'git' | 'local';
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState(value);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listId = React.useId();
  const base = basePath.trim().replace(/[\\/]+$/, '');
  const canBrowse = base.length > 0;

  React.useEffect(() => {
    const timer = window.setTimeout(() => setQuery(value), 180);
    return () => window.clearTimeout(timer);
  }, [value]);

  React.useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, []);

  const suggestions = useQuery({
    queryKey: ['subdirectory-suggestions', scope, base, query],
    queryFn: () => api.projects.subdirectories(base, query, scope),
    enabled: open && canBrowse,
    staleTime: 10_000,
  });

  const directories = open && canBrowse ? (suggestions.data?.directories ?? []) : [];

  const choosePath = (pathValue: string) => {
    const next = pathValue.endsWith('/') ? pathValue : `${pathValue}/`;
    onChange(next);
    setQuery(next);
    setOpen(true);
    setActiveIndex(-1);
    window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(next.length, next.length);
    }, 0);
  };

  const select = (directory: DirectorySuggestion) => {
    choosePath(directory.path);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (!open) {
      if (event.key === 'ArrowDown') setOpen(true);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current) => Math.min(current + 1, directories.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current) => Math.max(current - 1, 0));
    } else if (event.key === 'Enter' && activeIndex >= 0) {
      const directory = directories[activeIndex];
      if (directory) {
        event.preventDefault();
        select(directory);
      }
    }
  };

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <div className="flex h-9 items-stretch overflow-hidden rounded-md border border-line-strong bg-[#0a0c0f] shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)] focus-within:border-accent/45 focus-within:ring-2 focus-within:ring-accent/15">
        <span
          className="flex max-w-[48%] shrink-0 items-center truncate border-r border-line/70 px-2.5 font-mono text-[10px] text-subtle"
          title={base || 'automatic project folder'}
        >
          {base ? `${base}/` : 'auto project folder/'}
        </span>
        <input
          ref={inputRef}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
            setOpen(true);
            setActiveIndex(-1);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          placeholder="sub/directory (optional)"
          spellCheck={false}
          autoComplete="off"
          role="combobox"
          aria-expanded={open && canBrowse}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-label="Execution working directory"
          className="h-full min-w-0 flex-1 bg-transparent px-2.5 font-mono text-[11px] text-ink outline-none placeholder:text-subtle/70"
        />
      </div>

      {open && canBrowse ? (
        <div
          id={listId}
          className="absolute inset-x-0 top-[calc(100%+4px)] z-50 overflow-hidden rounded-md border border-line-strong bg-[#0b0d10] shadow-[0_16px_40px_rgba(0,0,0,0.55)]"
        >
          {suggestions.isFetching && directories.length === 0 ? (
            <div className="flex items-center gap-2 px-3 py-2.5 text-[10.5px] text-subtle">
              <Loader2 className="h-3 w-3 animate-spin" />
              Reading folders…
            </div>
          ) : suggestions.isError ? (
            <div className="px-3 py-2.5 text-[10.5px] text-danger/80">
              Could not read folders.
            </div>
          ) : directories.length === 0 ? (
            <div className="px-3 py-2.5 text-[10.5px] text-subtle">No matching folders.</div>
          ) : (
            <div className="max-h-56 overflow-y-auto py-1">
              {directories.map((directory, index) => (
                <button
                  key={directory.path}
                  type="button"
                  onMouseDown={(event) => {
                    event.preventDefault();
                    select(directory);
                  }}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={cn(
                    'flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors',
                    index === activeIndex ? 'bg-white/[0.06]' : 'hover:bg-white/[0.04]',
                  )}
                >
                  <Folder className="h-3.5 w-3.5 shrink-0 text-subtle/70" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-muted">
                    {directory.path}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
