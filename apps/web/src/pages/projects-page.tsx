import * as React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Boxes,
  ChevronDown,
  ChevronUp,
  Cpu,
  FolderOpen,
  GitBranch,
  GripVertical,
  HardDrive,
  LayoutGrid,
  List,
  MemoryStick,
  Plus,
  Search,
  TriangleAlert,
} from 'lucide-react';
import type { ProjectDto } from '@server-manager/shared';
import { DeploymentsPanel } from '@/components/deployments/deployments-panel';
import { GroupsPanel } from '@/components/groups/groups-panel';
import { LogsPanel } from '@/components/logs/logs-panel';
import { PageHeader } from '@/components/layout/page-header';
import { AddProjectDialog } from '@/components/projects/project-form';
import { ProjectActions } from '@/components/projects/project-actions';
import { StatusBadge } from '@/components/projects/status-badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useReorderProjects } from '@/hooks/use-project-actions';
import { useProjects } from '@/hooks/use-queries';
import { cn, formatBytes, formatCpu, relativeTime, repositoryLabel } from '@/lib/utils';

type Filter = 'all' | 'running' | 'stopped' | 'errors';
type ViewMode = 'cards' | 'table';

const VIEW_STORAGE_KEY = 'server-manager:projects-view';

function readStoredView(): ViewMode {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === 'table' ? 'table' : 'cards';
  } catch {
    return 'cards';
  }
}

export function ProjectsPage() {
  const projects = useProjects();
  const reorder = useReorderProjects();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const activeTab =
    requestedTab === 'deployments' || requestedTab === 'logs' || requestedTab === 'groups'
      ? requestedTab
      : 'projects';

  const setActiveTab = React.useCallback(
    (value: string) => {
      const next = new URLSearchParams(searchParams);
      if (value === 'projects') {
        next.delete('tab');
      } else {
        next.set('tab', value);
      }
      if (value !== 'logs') {
        next.delete('project');
      }
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const [filter, setFilter] = React.useState<Filter>('all');
  const [search, setSearch] = React.useState('');
  const [view, setView] = React.useState<ViewMode>(readStoredView);

  React.useEffect(() => {
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, view);
    } catch {
      // Storage can be unavailable in private mode; the toggle still works for this session.
    }
  }, [view]);

  const list = projects.data ?? [];

  const counts = React.useMemo(
    () => ({
      all: list.length,
      running: list.filter(
        (project) =>
          project.runtime.status === 'running' ||
          project.runtime.status === 'starting' ||
          project.runtime.status === 'stopping',
      ).length,
      stopped: list.filter((project) => project.runtime.status === 'stopped').length,
      errors: list.filter((project) => project.runtime.status === 'crashed').length,
    }),
    [list],
  );

  const filtered = list.filter((project) => {
    if (filter === 'running' && !['running', 'starting', 'stopping'].includes(project.runtime.status))
      return false;
    if (filter === 'stopped' && project.runtime.status !== 'stopped') return false;
    if (filter === 'errors' && project.runtime.status !== 'crashed') return false;
    const needle = search.trim().toLowerCase();
    if (!needle) return true;
    return (
      project.name.toLowerCase().includes(needle) ||
      project.repositoryUrl.toLowerCase().includes(needle) ||
      project.installDirectory.toLowerCase().includes(needle) ||
      project.branch.toLowerCase().includes(needle)
    );
  });

  /**
   * Persist an ordering of the currently visible projects while leaving hidden
   * projects (search/filter) in their existing slots. The server always stores
   * one global order, so cards and the overview tab stay in sync.
   */
  const handleReorder = (nextVisibleIds: string[]) => {
    if (reorder.isPending) return;
    const visible = new Set(filtered.map((project) => project.id));
    if (nextVisibleIds.length !== visible.size) return;
    const fullIds = list.map((project) => project.id);
    let cursor = 0;
    for (let index = 0; index < fullIds.length; index += 1) {
      const id = fullIds[index] as string;
      if (visible.has(id)) {
        const replacement = nextVisibleIds[cursor];
        if (!replacement) return;
        fullIds[index] = replacement;
        cursor += 1;
      }
    }
    if (cursor !== nextVisibleIds.length) return;
    reorder.mutate(fullIds);
  };

  return (
    <div className="animate-fade-in">
      <PageHeader
        eyebrow="Inventory"
        title="Projects"
        description="Manage registered repositories, child processes, and deployment history."
        actions={
          <AddProjectDialog
            trigger={
              <Button size="sm">
                <Plus className="h-3.5 w-3.5" />
                New project
              </Button>
            }
            onCreated={(project) => navigate(`/projects/${project.id}`)}
          />
        }
      />

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList>
          <TabsTrigger value="projects">Projects</TabsTrigger>
          <TabsTrigger value="groups">Groups</TabsTrigger>
          <TabsTrigger value="deployments">Deployments</TabsTrigger>
          <TabsTrigger value="logs">Logs</TabsTrigger>
        </TabsList>

        <TabsContent value="projects">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-line bg-panel/60 p-1">
          {(
            [
              ['all', 'All', counts.all],
              ['running', 'Running', counts.running],
              ['stopped', 'Stopped', counts.stopped],
              ['errors', 'Errors', counts.errors],
            ] as const
          ).map(([value, label, count]) => (
            <button
              key={value}
              type="button"
              onClick={() => setFilter(value)}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-[11px] font-medium transition-colors',
                filter === value
                  ? 'bg-elevated text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
                  : 'text-subtle hover:text-muted',
              )}
            >
              {label}
              <span
                className={cn(
                  'rounded-[3px] px-1.5 py-px font-mono text-[9px]',
                  filter === value ? 'bg-white/[0.07] text-muted' : 'text-subtle/70',
                )}
              >
                {count}
              </span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-[260px] sm:flex-none">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search projects or repositories"
              className="h-8 pl-8 text-[12px]"
            />
          </div>
          <div
            role="group"
            aria-label="Projects view"
            className="flex shrink-0 items-center gap-0.5 rounded-lg border border-line bg-panel/60 p-1"
          >
            {(
              [
                ['cards', 'Card view', LayoutGrid],
                ['table', 'Table view', List],
              ] as const
            ).map(([value, label, Icon]) => (
              <button
                key={value}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={view === value}
                onClick={() => setView(value)}
                className={cn(
                  'grid h-7 w-7 place-items-center rounded-[5px] transition-colors',
                  view === value
                    ? 'bg-elevated text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
                    : 'text-subtle hover:text-muted',
                )}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            ))}
          </div>
        </div>
      </div>

      {projects.isPending ? (
        view === 'cards' ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton key={index} className="h-[190px] rounded-lg" />
            ))}
          </div>
        ) : (
          <div className="space-y-2 rounded-lg border border-line bg-panel/50 p-3">
            {Array.from({ length: 7 }).map((_, index) => (
              <Skeleton key={index} className="h-12 rounded-md" />
            ))}
          </div>
        )
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-line bg-panel/50">
          <EmptyState
            icon={filter === 'all' ? Boxes : TriangleAlert}
            title={
              list.length === 0
                ? 'No applications yet'
                : filter === 'errors'
                  ? 'No crashed projects'
                  : 'No projects match this filter'
            }
            description={
              list.length === 0
                ? 'Register a Git repository and Server-manager will take care of cloning, building, and process supervision.'
                : 'Try changing the filter or search query.'
            }
            action={
              list.length === 0 ? (
                <AddProjectDialog
                  trigger={
                    <Button size="sm">
                      <Plus className="h-3.5 w-3.5" />
                      Register a project
                    </Button>
                  }
                />
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setFilter('all');
                    setSearch('');
                  }}
                >
                  Clear filters
                </Button>
              )
            }
          />
        </div>
      ) : view === 'cards' ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((project) => (
            <ProjectCard key={project.id} project={project} navigate={navigate} />
          ))}
        </div>
      ) : (
        <ProjectTable
          projects={filtered}
          allProjects={list}
          navigate={navigate}
          reordering={reorder.isPending}
          onReorder={handleReorder}
        />
      )}
        </TabsContent>

        <TabsContent value="deployments">
          <DeploymentsPanel />
        </TabsContent>

        <TabsContent value="logs">
          <LogsPanel />
        </TabsContent>

        <TabsContent value="groups">
          <GroupsPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ProjectCard({
  project,
  navigate,
}: {
  project: ProjectDto;
  navigate: ReturnType<typeof useNavigate>;
}) {
  return (
    <div
      onClick={() => navigate(`/projects/${project.id}`)}
      className="group flex cursor-pointer flex-col rounded-lg border border-line bg-panel/70 p-4 transition-all duration-150 hover:border-line-strong hover:bg-panel"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-elevated font-mono text-[10px] font-medium uppercase text-muted">
            {project.name.slice(0, 2)}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium text-ink">{project.name}</div>
            <div className="mt-0.5 flex items-center gap-1.5">
              <span className="font-mono text-[9px] text-subtle">:{project.port ?? '-'}</span>
            </div>
          </div>
        </div>
        <StatusBadge status={project.runtime.status} />
      </div>

      <div className="mt-3 flex items-center gap-1.5 text-[10px] text-subtle">
        {project.sourceType === 'local' ? (
          <>
            <FolderOpen className="h-3 w-3 shrink-0" />
            <span className="truncate">{project.installDirectory}</span>
            <span className="shrink-0 rounded border border-line px-1 font-mono text-[8px] uppercase">
              local
            </span>
          </>
        ) : (
          <>
            <GitBranch className="h-3 w-3 shrink-0" />
            <span className="truncate">{repositoryLabel(project.repositoryUrl)}</span>
            <span className="text-subtle/40">·</span>
            <span className="shrink-0 font-mono">{project.branch}</span>
          </>
        )}
      </div>

      <div className="mt-3 grid grid-cols-2 divide-x divide-y divide-line/60 rounded-md border border-line/70 bg-[#0a0c0f]/60 sm:grid-cols-4 sm:divide-y-0">
        <div className="px-2.5 py-2">
          <div className="flex items-center gap-1 text-[8.5px] uppercase tracking-[0.05em] text-subtle">
            <Cpu className="h-2.5 w-2.5" /> CPU
          </div>
          <div className="mt-1 font-mono text-[10.5px] text-muted">
            {formatCpu(project.runtime.cpuPercent)}
          </div>
        </div>
        <div className="px-2.5 py-2">
          <div className="flex items-center gap-1 text-[8.5px] uppercase tracking-[0.05em] text-subtle">
            <MemoryStick className="h-2.5 w-2.5" /> Memory
          </div>
          <div className="mt-1 font-mono text-[10.5px] text-muted">
            {formatBytes(project.runtime.memoryBytes)}
          </div>
        </div>
        <div className="px-2.5 py-2">
          <div className="flex items-center gap-1 text-[8.5px] uppercase tracking-[0.05em] text-subtle">
            <HardDrive className="h-2.5 w-2.5" /> Disk
          </div>
          <div className="mt-1 font-mono text-[10.5px] text-muted">
            {project.runtime.diskBytes !== null ? formatBytes(project.runtime.diskBytes) : '-'}
          </div>
        </div>
        <div className="px-2.5 py-2">
          <div className="text-[8.5px] uppercase tracking-[0.05em] text-subtle">PID</div>
          <div className="mt-1 font-mono text-[10.5px] text-muted">
            {project.runtime.pid ?? '-'}
          </div>
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between gap-2 pt-0.5">
        <div className="min-w-0 truncate whitespace-nowrap text-[9.5px] text-subtle">
          {project.lastDeployedAt
            ? `Deployed ${relativeTime(project.lastDeployedAt)}`
            : 'Never deployed'}
        </div>
        <div className="shrink-0" onClick={(event) => event.stopPropagation()}>
          <ProjectActions project={project} />
        </div>
      </div>
    </div>
  );
}

function ProjectTable({
  projects,
  allProjects,
  navigate,
  reordering,
  onReorder,
}: {
  projects: ProjectDto[];
  allProjects: ProjectDto[];
  navigate: ReturnType<typeof useNavigate>;
  reordering: boolean;
  onReorder: (nextVisibleIds: string[]) => void;
}) {
  const [draggingId, setDraggingId] = React.useState<string | null>(null);
  const [dropTarget, setDropTarget] = React.useState<{
    id: string;
    edge: 'before' | 'after';
  } | null>(null);

  const visibleIds = projects.map((project) => project.id);

  const resetDrag = React.useCallback(() => {
    setDraggingId(null);
    setDropTarget(null);
  }, []);

  const startDrag = (event: React.DragEvent, id: string) => {
    if (reordering) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', id);
    setDraggingId(id);
    setDropTarget(null);
  };

  const dragOver = (event: React.DragEvent, id: string) => {
    if (reordering || !draggingId || draggingId === id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const edge: 'before' | 'after' =
      event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setDropTarget((current) =>
      current?.id === id && current.edge === edge ? current : { id, edge },
    );
  };

  const drop = (event: React.DragEvent, id: string) => {
    event.preventDefault();
    if (reordering || !draggingId || draggingId === id) {
      resetDrag();
      return;
    }
    const edge = dropTarget?.id === id ? dropTarget.edge : 'before';
    const next = visibleIds.filter((projectId) => projectId !== draggingId);
    const targetIndex = next.indexOf(id);
    if (targetIndex < 0) {
      resetDrag();
      return;
    }
    next.splice(edge === 'after' ? targetIndex + 1 : targetIndex, 0, draggingId);
    onReorder(next);
    resetDrag();
  };

  const moveBy = (id: string, delta: -1 | 1) => {
    if (reordering) return;
    const from = visibleIds.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= visibleIds.length) return;
    const next = [...visibleIds];
    next.splice(from, 1);
    next.splice(to, 0, id);
    onReorder(next);
  };

  return (
    <div className="overflow-hidden rounded-lg border border-line bg-panel/50">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-2.5">
        <div className="flex items-center gap-1.5 text-[10px] text-subtle">
          <GripVertical className="h-3 w-3" />
          Drag rows (or use ↑ / ↓) to reorder. This order is shared with card view and Overview.
        </div>
        <span className="font-mono text-[9px] text-subtle" aria-live="polite">
          {reordering ? 'Saving order…' : ''}
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[908px] text-left">
          <thead>
            <tr className="border-b border-line/60 text-[9.5px] uppercase tracking-[0.08em] text-subtle">
              <th className="w-[104px] whitespace-nowrap px-3 py-2.5 font-medium">Order</th>
              <th className="px-3 py-2.5 font-medium">Project</th>
              <th className="w-[96px] whitespace-nowrap px-3 py-2.5 font-medium">Status</th>
              <th className="w-[70px] whitespace-nowrap px-3 py-2.5 font-medium">PID</th>
              <th className="w-[64px] whitespace-nowrap px-3 py-2.5 font-medium">CPU</th>
              <th className="w-[88px] whitespace-nowrap px-3 py-2.5 font-medium">Memory</th>
              <th className="w-[88px] whitespace-nowrap px-3 py-2.5 font-medium">Disk</th>
              <th className="w-[110px] whitespace-nowrap px-3 py-2.5 font-medium">Deployed</th>
              <th className="w-[172px] whitespace-nowrap px-3 py-2.5 text-right font-medium">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project, visibleIndex) => {
              const position = allProjects.findIndex((entry) => entry.id === project.id) + 1;
              const indicator = dropTarget?.id === project.id ? dropTarget.edge : null;
              const indicatorClass =
                indicator === 'before'
                  ? 'border-t-2 border-t-accent'
                  : indicator === 'after'
                    ? 'border-b-2 border-b-accent'
                    : '';
              return (
                <tr
                  key={project.id}
                  onClick={() => navigate(`/projects/${project.id}`)}
                  onDragOver={(event) => dragOver(event, project.id)}
                  onDrop={(event) => drop(event, project.id)}
                  className={cn(
                    'table-row-hover cursor-pointer border-b border-line/50 last:border-b-0',
                    draggingId === project.id && 'opacity-40',
                    indicator === 'before' && 'bg-accent/[0.045]',
                    indicator === 'after' && 'bg-accent/[0.045]',
                  )}
                >
                  <td
                    onClick={(event) => event.stopPropagation()}
                    className={cn(
                      'px-3 py-2.5',
                      indicatorClass,
                    )}
                  >
                    <div className="flex items-center gap-0.5">
                      <span
                        role="button"
                        tabIndex={0}
                        draggable={!reordering}
                        aria-label={`Reorder ${project.name}. Drag, or focus and press arrow up or down.`}
                        title="Drag to reorder, or use ↑ / ↓"
                        onDragStart={(event) => startDrag(event, project.id)}
                        onDragEnd={resetDrag}
                        onKeyDown={(event) => {
                          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                          event.preventDefault();
                          event.stopPropagation();
                          moveBy(project.id, event.key === 'ArrowUp' ? -1 : 1);
                        }}
                        className={cn(
                          'grid h-6 w-5 place-items-center rounded text-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                          reordering
                            ? 'cursor-not-allowed opacity-40'
                            : 'cursor-grab hover:bg-white/[0.06] hover:text-muted active:cursor-grabbing',
                        )}
                      >
                        <GripVertical className="h-3.5 w-3.5" />
                      </span>
                      <span className="w-4 text-center font-mono text-[9px] text-subtle/80">
                        {position.toString().padStart(2, '0')}
                      </span>
                      <button
                        type="button"
                        aria-label={`Move ${project.name} up`}
                        disabled={reordering || visibleIndex === 0}
                        onClick={() => moveBy(project.id, -1)}
                        className="grid h-6 w-5 place-items-center rounded text-subtle/70 transition-colors hover:bg-white/[0.06] hover:text-muted disabled:pointer-events-none disabled:opacity-25"
                      >
                        <ChevronUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${project.name} down`}
                        disabled={reordering || visibleIndex === visibleIds.length - 1}
                        onClick={() => moveBy(project.id, 1)}
                        className="grid h-6 w-5 place-items-center rounded text-subtle/70 transition-colors hover:bg-white/[0.06] hover:text-muted disabled:pointer-events-none disabled:opacity-25"
                      >
                        <ChevronDown className="h-3 w-3" />
                      </button>
                    </div>
                  </td>
                  <td
                    className={cn(
                      'px-3 py-2.5',
                      indicatorClass,
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-elevated font-mono text-[9px] font-medium uppercase text-muted">
                        {project.name.slice(0, 2)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[12px] font-medium text-ink">
                            {project.name}
                          </span>
                          <span className="shrink-0 font-mono text-[9px] text-subtle">
                            :{project.port ?? '-'}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[9.5px] text-subtle">
                          {project.sourceType === 'local' ? (
                            <>
                              <FolderOpen className="h-2.5 w-2.5 shrink-0" />
                              <span className="truncate">{project.installDirectory}</span>
                              <span className="rounded border border-line px-1 font-mono text-[8px] uppercase">
                                local
                              </span>
                            </>
                          ) : (
                            <>
                              <GitBranch className="h-2.5 w-2.5 shrink-0" />
                              <span className="truncate">
                                {repositoryLabel(project.repositoryUrl)}
                              </span>
                              <span className="text-subtle/40">·</span>
                              <span className="font-mono">{project.branch}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td
                    className={cn(
                      'px-3 py-2.5',
                      indicatorClass,
                    )}
                  >
                    <StatusBadge status={project.runtime.status} />
                  </td>
                  <td
                    className={cn(
                      'px-3 py-2.5 font-mono text-[10px] text-subtle',
                      indicatorClass,
                    )}
                  >
                    {project.runtime.pid ?? '-'}
                  </td>
                  <td
                    className={cn(
                      'px-3 py-2.5 font-mono text-[10px] text-muted',
                      indicatorClass,
                    )}
                  >
                    {formatCpu(project.runtime.cpuPercent)}
                  </td>
                  <td
                    className={cn(
                      'px-3 py-2.5 font-mono text-[10px] text-muted',
                      indicatorClass,
                    )}
                  >
                    {formatBytes(project.runtime.memoryBytes)}
                  </td>
                  <td
                    className={cn(
                      'px-3 py-2.5 font-mono text-[10px] text-muted',
                      indicatorClass,
                    )}
                  >
                    {project.runtime.diskBytes !== null
                      ? formatBytes(project.runtime.diskBytes)
                      : '-'}
                  </td>
                  <td
                    className={cn(
                      'whitespace-nowrap px-3 py-2.5 text-[10px] text-subtle',
                      indicatorClass,
                    )}
                  >
                    {project.lastDeployedAt ? relativeTime(project.lastDeployedAt) : 'Never'}
                  </td>
                  <td
                    onClick={(event) => event.stopPropagation()}
                    className={cn(
                      'px-2 py-1.5',
                      indicatorClass,
                    )}
                  >
                    <ProjectActions project={project} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
