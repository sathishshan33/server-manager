import { useSearchParams } from 'react-router-dom';
import { ScrollText, TerminalSquare } from 'lucide-react';
import { LogViewer } from '@/components/logs/log-viewer';
import { StatusDot } from '@/components/projects/status-badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useProjects } from '@/hooks/use-queries';
import { cn } from '@/lib/utils';

export function LogsPanel() {
  const projects = useProjects();
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('project');
  const selected = projects.data?.find((project) => project.id === requested) ?? projects.data?.[0];

  const selectProject = (projectId: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('project', projectId);
    setSearchParams(next, { replace: true });
  };

  if (projects.isPending) {
    return (
      <div className="grid gap-4 lg:grid-cols-[250px_minmax(0,1fr)]">
        <Skeleton className="h-[520px]" />
        <Skeleton className="h-[520px]" />
      </div>
    );
  }

  if (!projects.data || projects.data.length === 0) {
    return (
      <div className="rounded-lg border border-line bg-panel/50">
        <EmptyState
          icon={ScrollText}
          title="No logs to show"
          description="Register and deploy a project to start collecting process output."
        />
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[250px_minmax(0,1fr)]">
      <aside className="hidden overflow-hidden rounded-lg border border-line bg-panel/50 lg:block">
        <div className="border-b border-line/70 px-3 py-2.5">
          <div className="font-mono text-[9px] uppercase tracking-[0.1em] text-subtle">
            Projects
          </div>
        </div>
        <div className="max-h-[540px] overflow-y-auto p-1.5">
          {projects.data.map((project) => {
            const active = selected?.id === project.id;
            return (
              <button
                key={project.id}
                type="button"
                onClick={() => selectProject(project.id)}
                className={cn(
                  'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left transition-colors',
                  active ? 'bg-white/[0.06] text-ink' : 'text-muted hover:bg-white/[0.03]',
                )}
              >
                <StatusDot status={project.runtime.status} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11.5px] font-medium">{project.name}</div>
                  <div className="mt-0.5 truncate font-mono text-[9px] text-subtle">
                    {project.runtime.pid ? `pid ${project.runtime.pid}` : 'not running'}
                  </div>
                </div>
                {project.runtime.status === 'running' ? (
                  <TerminalSquare className="h-3 w-3 shrink-0 text-subtle/70" />
                ) : null}
              </button>
            );
          })}
        </div>
      </aside>

      {selected ? (
        <div className="min-w-0">
          <div className="mb-3 lg:hidden">
            <Select value={selected.id} onValueChange={selectProject}>
              <SelectTrigger className="h-9 w-full bg-panel">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {projects.data.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <LogViewer
            key={selected.id}
            projectId={selected.id}
            projectName={selected.name}
            runners={selected.runners}
            heightClassName="h-[calc(100vh-300px)] min-h-[420px]"
          />
        </div>
      ) : null}
    </div>
  );
}
