import * as React from 'react';
import { Check, Play, RotateCw } from 'lucide-react';
import type { ProjectDto, ProjectGroupDto } from '@server-manager/shared';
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

export function GroupRunnerSelectDialog({
  group,
  projects,
  action,
  open,
  onOpenChange,
  onConfirm,
  isPending = false,
}: {
  group: ProjectGroupDto;
  projects: ProjectDto[];
  action: 'start' | 'restart';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (runnerSelections: Record<string, string[]>) => void;
  isPending?: boolean;
}) {
  const buildInitialSelection = React.useCallback(() => {
    const map: Record<string, Set<string>> = {};
    for (const project of projects) {
      map[project.id] = new Set((project.runners ?? []).map((r) => r.id));
    }
    return map;
  }, [projects]);

  const [selections, setSelections] = React.useState<Record<string, Set<string>>>(
    buildInitialSelection,
  );

  React.useEffect(() => {
    if (open) {
      setSelections(buildInitialSelection());
    }
  }, [open, buildInitialSelection]);

  const toggleRunner = (projectId: string, runnerId: string) => {
    setSelections((current) => {
      const next = { ...current };
      const set = new Set(next[projectId] ?? []);
      if (set.has(runnerId)) set.delete(runnerId);
      else set.add(runnerId);
      next[projectId] = set;
      return next;
    });
  };

  const toggleProjectAll = (project: ProjectDto) => {
    const runners = project.runners ?? [];
    setSelections((current) => {
      const next = { ...current };
      const currentSet = next[project.id] ?? new Set<string>();
      const allSelected = runners.every((r) => currentSet.has(r.id));
      next[project.id] = allSelected ? new Set() : new Set(runners.map((r) => r.id));
      return next;
    });
  };

  const totalSelected = React.useMemo(() => {
    return Object.values(selections).reduce((sum, set) => sum + set.size, 0);
  }, [selections]);

  const handleConfirm = () => {
    const payload: Record<string, string[]> = {};
    for (const project of projects) {
      const orderedIds = (project.runners ?? [])
        .filter((r) => selections[project.id]?.has(r.id))
        .map((r) => r.id);
      if (orderedIds.length > 0) {
        payload[project.id] = orderedIds;
      }
    }
    if (Object.keys(payload).length === 0) return;
    onConfirm(payload);
    onOpenChange(false);
  };

  const Icon = action === 'start' ? Play : RotateCw;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {action === 'start' ? 'Start' : 'Restart'} Group: {group.name}
          </DialogTitle>
          <DialogDescription>
            Projects execute sequentially in group order. Select which runners to{' '}
            {action} for each project.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-3 overflow-y-auto px-5 py-4">
          {projects.map((project, projectIndex) => {
            const runners = project.runners ?? [];
            const projectSet = selections[project.id] ?? new Set<string>();
            const allChecked = runners.length > 0 && runners.every((r) => projectSet.has(r.id));

            return (
              <div
                key={project.id}
                className="rounded-md border border-line bg-[#0a0c0f]/70 p-3"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[10px] text-subtle">
                      #{projectIndex + 1}
                    </span>
                    <span className="text-[12px] font-medium text-ink">{project.name}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleProjectAll(project)}
                    className="text-[10.5px] text-accent hover:underline"
                  >
                    {allChecked ? 'Clear' : 'Select all'}
                  </button>
                </div>

                <div className="space-y-1.5">
                  {runners.map((runner, runnerIndex) => {
                    const checked = projectSet.has(runner.id);
                    return (
                      <button
                        key={runner.id}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() => toggleRunner(project.id, runner.id)}
                        className={cn(
                          'flex w-full items-start gap-2.5 rounded border px-2.5 py-2 text-left transition-colors',
                          checked
                            ? 'border-accent/40 bg-accent/[0.06]'
                            : 'border-line/70 bg-white/[0.01] hover:border-line-strong',
                        )}
                      >
                        <span
                          className={cn(
                            'mt-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center rounded border transition-colors',
                            checked
                              ? 'border-accent bg-accent text-black'
                              : 'border-line-strong bg-transparent',
                          )}
                        >
                          {checked ? <Check className="h-2.5 w-2.5 stroke-[3]" /> : null}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[9px] text-subtle">
                              {String(runnerIndex + 1).padStart(2, '0')}
                            </span>
                            <span className="truncate text-[11px] font-medium text-ink">
                              {runner.label}
                            </span>
                            {runner.port ? (
                              <span className="font-mono text-[9px] text-subtle">
                                :{runner.port}
                              </span>
                            ) : null}
                          </div>
                          <code className="mt-0.5 block truncate font-mono text-[9.5px] text-subtle">
                            {runner.command}
                          </code>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleConfirm} disabled={totalSelected === 0 || isPending}>
            <Icon className="h-3.5 w-3.5" />
            {action === 'start' ? 'Start' : 'Restart'} {totalSelected}{' '}
            {totalSelected === 1 ? 'runner' : 'runners'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
