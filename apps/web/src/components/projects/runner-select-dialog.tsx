import * as React from 'react';
import { Check, Play } from 'lucide-react';
import type { ProjectDto } from '@server-manager/shared';
import { StatusBadge } from '@/components/projects/status-badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export function RunnerSelectDialog({
  project,
  open,
  onOpenChange,
  onConfirm,
  isPending = false,
}: {
  project: ProjectDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (runnerIds: string[]) => void;
  isPending?: boolean;
}) {
  const runners = project.runners ?? [];
  const [selected, setSelected] = React.useState<Set<string>>(
    () => new Set(runners.map((r) => r.id)),
  );

  React.useEffect(() => {
    if (open) {
      setSelected(new Set((project.runners ?? []).map((r) => r.id)));
    }
  }, [open, project.runners]);

  const toggle = (runnerId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(runnerId)) next.delete(runnerId);
      else next.add(runnerId);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(runners.map((r) => r.id)));
  const clearAll = () => setSelected(new Set());

  const handleConfirm = () => {
    const orderedIds = runners.filter((r) => selected.has(r.id)).map((r) => r.id);
    if (orderedIds.length === 0) return;
    onConfirm(orderedIds);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Start {project.name}</DialogTitle>
          <DialogDescription>
            Select which runners to start. Selected runners launch sequentially in the order shown below.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 px-5 py-4">
          <div className="flex items-center justify-between text-[11px] text-subtle">
            <span>
              {selected.size} of {runners.length} selected
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={selectAll}
                className="text-accent hover:underline"
              >
                Select all
              </button>
              <span className="text-line-strong">·</span>
              <button
                type="button"
                onClick={clearAll}
                className="hover:text-muted hover:underline"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="max-h-[320px] space-y-1.5 overflow-y-auto">
            {runners.map((runner, index) => {
              const checked = selected.has(runner.id);
              const rt = project.runtime.runners?.find((entry) => entry.runnerId === runner.id);
              return (
                <button
                  key={runner.id}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  onClick={() => toggle(runner.id)}
                  className={cn(
                    'flex w-full items-start gap-2.5 rounded-md border px-3 py-2.5 text-left transition-colors',
                    checked
                      ? 'border-accent/40 bg-accent/[0.06]'
                      : 'border-line bg-white/[0.015] hover:border-line-strong',
                  )}
                >
                  <span
                    className={cn(
                      'mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border transition-colors',
                      checked
                        ? 'border-accent bg-accent text-black'
                        : 'border-line-strong bg-transparent',
                    )}
                  >
                    {checked ? <Check className="h-3 w-3 stroke-[3]" /> : null}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[9px] text-subtle">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <span className="truncate text-[12px] font-medium text-ink">
                        {runner.label}
                      </span>
                      {runner.port ? (
                        <span className="font-mono text-[9.5px] text-subtle">:{runner.port}</span>
                      ) : null}
                      {rt ? (
                        <span className="ml-auto shrink-0">
                          <StatusBadge status={rt.status} />
                        </span>
                      ) : null}
                    </div>
                    <code className="mt-1 block truncate font-mono text-[10px] text-subtle">
                      {runner.command}
                    </code>
                    {runner.workingDirectory ? (
                      <div className="mt-0.5 truncate font-mono text-[9px] text-subtle/70">
                        in /{runner.workingDirectory}
                      </div>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleConfirm} disabled={selected.size === 0 || isPending}>
            <Play className="h-3.5 w-3.5" />
            Start {selected.size} {selected.size === 1 ? 'runner' : 'runners'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
