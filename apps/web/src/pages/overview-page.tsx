import * as React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowUpRight,
  Boxes,
  Clock3,
  Cpu,
  FolderOpen,
  GitBranch,
  HardDrive,
  Layers,
  MemoryStick,
  Plus,
  Radio,
  RotateCw,
  Server,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import type { ProjectDto } from '@server-manager/shared';
import { PageHeader } from '@/components/layout/page-header';
import { AddProjectDialog } from '@/components/projects/project-form';
import { ProjectActions } from '@/components/projects/project-actions';
import { StatusBadge } from '@/components/projects/status-badge';
import { DeploymentStatusBadge } from '@/components/deployments/deployment-status';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useOverview } from '@/hooks/use-queries';
import {
  cn,
  compactHash,
  formatBytes,
  formatCpu,
  formatUptime,
  relativeTime,
  repositoryLabel,
} from '@/lib/utils';

export function OverviewPage() {
  const overview = useOverview();
  const navigate = useNavigate();
  const [refreshing, setRefreshing] = React.useState(false);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await overview.refetch();
    } finally {
      setRefreshing(false);
    }
  };

  if (overview.isPending) return <OverviewSkeleton />;

  if (overview.isError) {
    return (
      <div>
        <PageHeader title="Overview" eyebrow="Dashboard" />
        <Card className="p-8 text-center">
          <TriangleAlert className="mx-auto mb-3 h-5 w-5 text-danger" />
          <p className="text-[13px] text-ink">Could not load dashboard data.</p>
          <p className="mt-1 text-[11px] text-subtle">Check the daemon and database connection.</p>
          <Button variant="secondary" size="sm" className="mt-4" onClick={() => void refresh()}>
            Try again
          </Button>
        </Card>
      </div>
    );
  }

  const data = overview.data;
  const { stats, system, daemon, projects, recentDeployments } = data;

  const statCards = [
    {
      label: 'Total projects',
      value: stats.totalProjects,
      hint: 'registered',
      icon: Layers,
      accent: false,
      success: false,
    },
    {
      label: 'Running',
      value: stats.runningProjects,
      hint: 'managed processes',
      icon: Activity,
      success: true,
      accent: false,
    },
    {
      label: 'Stopped',
      value: stats.stoppedProjects,
      hint: 'idle projects',
      icon: Boxes,
      accent: false,
      success: false,
    },
    {
      label: 'Errors',
      value: stats.crashedProjects,
      hint: 'need attention',
      icon: TriangleAlert,
      accent: stats.crashedProjects > 0,
      success: false,
      danger: stats.crashedProjects > 0,
    },
    {
      label: 'System CPU',
      value: `${formatCpu(system.cpuUsagePercent)}`,
      hint: `apps ${formatCpu(stats.totalCpuPercent)}`,
      icon: Cpu,
      accent: false,
      success: false,
    },
    {
      label: 'Memory',
      value: formatBytes(system.memoryUsedBytes),
      hint: `${system.memoryPercent.toFixed(0)}% of ${formatBytes(system.memoryTotalBytes)}`,
      icon: MemoryStick,
      accent: false,
      success: false,
    },
    {
      label: 'System uptime',
      value: formatUptime(stats.systemUptimeSeconds),
      hint: `${system.cpuCores} CPU cores`,
      icon: Clock3,
      accent: false,
      success: false,
    },
    {
      label: 'Daemon',
      value: 'Online',
      hint: `PID ${daemon.pid} · ${formatUptime(stats.daemonUptimeSeconds)}`,
      icon: Radio,
      success: true,
      accent: false,
    },
  ];

  return (
    <div className="animate-fade-in">
      <PageHeader
        eyebrow="Control plane"
        title="Overview"
        description="Processes, deployments, and host health."
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => void refresh()}
              aria-label="Refresh dashboard"
            >
              <RotateCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            </Button>
            <AddProjectDialog
              trigger={
                <Button size="sm">
                  <Plus className="h-3.5 w-3.5" />
                  New project
                </Button>
              }
              onCreated={(project) => navigate(`/projects/${project.id}`)}
            />
          </>
        }
      />

      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4 2xl:grid-cols-8">
        {statCards.map((card) => (
          <div
            key={card.label}
            className={cn(
              'group rounded-lg border border-line bg-panel/70 p-3.5 transition-colors hover:border-line-strong',
              card.danger && 'border-danger/20 bg-danger/[0.025]',
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-[0.06em] text-subtle">
                {card.label}
              </span>
              <card.icon
                className={cn(
                  'h-3.5 w-3.5',
                  card.danger
                    ? 'text-danger/70'
                    : card.success
                      ? 'text-success/70'
                      : card.accent
                        ? 'text-accent/70'
                        : 'text-subtle/60',
                )}
                strokeWidth={1.7}
              />
            </div>
            <div
              className={cn(
                'stat-value mt-2.5 truncate text-[22px] font-semibold leading-none',
                card.danger
                  ? 'text-danger'
                  : card.success
                    ? 'text-success'
                    : card.accent
                      ? 'text-accent'
                      : 'text-ink',
              )}
            >
              {card.value}
            </div>
            <div className="mt-1.5 truncate text-[10px] text-subtle">{card.hint}</div>
          </div>
        ))}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_330px]">
        <Card className="overflow-hidden">
          <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-line/70 pb-3.5">
            <CardTitle>Applications</CardTitle>
            <Button variant="outline" size="sm" asChild>
              <Link to="/projects">
                All projects <ArrowUpRight className="h-3 w-3" />
              </Link>
            </Button>
          </CardHeader>

          {projects.length === 0 ? (
            <EmptyState
              icon={Boxes}
              title="No projects yet"
              description="Register a Git repository and Server-manager will clone, build and supervise it as a child process."
              action={
                <AddProjectDialog
                  trigger={
                    <Button size="sm">
                      <Plus className="h-3.5 w-3.5" />
                      Add your first project
                    </Button>
                  }
                />
              }
            />
          ) : (
            <>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[760px] text-left">
                  <thead>
                    <tr className="border-b border-line/60 text-[9.5px] uppercase tracking-[0.08em] text-subtle">
                      <th className="px-4 py-2.5 font-medium">Project</th>
                      <th className="w-[96px] whitespace-nowrap px-3 py-2.5 font-medium">Status</th>
                      <th className="w-[70px] whitespace-nowrap px-3 py-2.5 font-medium">PID</th>
                      <th className="w-[60px] whitespace-nowrap px-3 py-2.5 font-medium">CPU</th>
                      <th className="w-[84px] whitespace-nowrap px-3 py-2.5 font-medium">Memory</th>
                      <th className="w-[108px] whitespace-nowrap px-3 py-2.5 font-medium">Deployed</th>
                      <th className="w-[172px] whitespace-nowrap px-3 py-2.5 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.map((project) => (
                      <ProjectRow key={project.id} project={project} navigate={navigate} />
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="divide-y divide-line/60 md:hidden">
                {projects.map((project) => (
                  <ProjectMobileRow key={project.id} project={project} navigate={navigate} />
                ))}
              </div>
            </>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <CardTitle>System</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <MetricBar
                icon={Cpu}
                label="CPU"
                value={system.cpuUsagePercent}
                text={`${formatCpu(system.cpuUsagePercent)}`}
                detail={`${system.cpuCores} cores · load ${system.loadAverage[0]?.toFixed(2) ?? '0.00'}`}
              />
              <MetricBar
                icon={MemoryStick}
                label="Memory"
                value={system.memoryPercent}
                text={formatBytes(system.memoryUsedBytes)}
                detail={`${formatBytes(system.memoryTotalBytes)} total`}
              />
              <div className="grid grid-cols-2 gap-2 pt-1">
                <MiniStat icon={HardDrive} label="Arch" value={system.arch} />
                <MiniStat icon={Server} label="Node" value={system.nodeVersion} />
                <MiniStat icon={Clock3} label="Uptime" value={formatUptime(system.uptimeSeconds)} />
                <MiniStat
                  icon={Zap}
                  label="Managed"
                  value={`${projects.filter((project) => project.runtime.status === 'running').length} running`}
                />
              </div>
              <div className="rounded-md border border-line/70 bg-[#0a0c0f] px-3 py-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="h-1.5 w-1.5 rounded-full bg-success shadow-[0_0_7px_rgba(94,234,212,0.5)]" />
                    <span className="text-[10.5px] font-medium text-muted">server-manager daemon</span>
                  </div>
                  <span className="font-mono text-[9px] text-subtle">pid {daemon.pid}</span>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[9px] text-subtle">
                  <span>CPU {formatCpu(daemon.cpuPercent)}</span>
                  <span className="text-right">RAM {formatBytes(daemon.memoryBytes)}</span>
                </div>
                <div className="mt-1.5 grid grid-cols-2 gap-2 font-mono text-[9px] text-subtle">
                  <span className="truncate">{daemon.host}:{daemon.port}</span>
                  <span className="text-right">{daemon.shutdownMode} on stop</span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
              <CardTitle>Recent deployments</CardTitle>
              <Button variant="ghost" size="icon-sm" asChild aria-label="View all deployments">
                <Link to="/deployments">
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              </Button>
            </CardHeader>
            <div className="border-t border-line/70">
              {recentDeployments.length === 0 ? (
                <div className="px-4 py-7 text-center text-[10.5px] text-subtle">
                  Deployments will appear here.
                </div>
              ) : (
                recentDeployments.slice(0, 5).map((deployment) => (
                  <Link
                    key={deployment.id}
                    to={`/projects/${deployment.projectId}?tab=deployments`}
                    className="table-row-hover flex items-start gap-2.5 border-b border-line/50 px-4 py-2.5 last:border-b-0"
                  >
                    <div className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded border border-line bg-elevated">
                      <GitBranch className="h-3 w-3 text-subtle" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[11px] font-medium text-muted">
                          {deployment.projectName ?? 'Project'}
                        </span>
                        <span className="shrink-0 font-mono text-[9px] text-subtle">
                          {relativeTime(deployment.startedAt)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span className="truncate font-mono text-[9px] text-subtle">
                          {compactHash(deployment.commitHash)}
                        </span>
                        <DeploymentStatusBadge status={deployment.status} className="scale-[0.92]" />
                      </div>
                    </div>
                  </Link>
                ))
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function ProjectRow({
  project,
  navigate,
}: {
  project: ProjectDto;
  navigate: ReturnType<typeof useNavigate>;
}) {
  return (
    <tr
      onClick={() => navigate(`/projects/${project.id}`)}
      className="table-row-hover cursor-pointer border-b border-line/50 last:border-b-0"
    >
      <td className="px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-elevated font-mono text-[9px] font-medium uppercase text-muted">
            {project.name.slice(0, 2)}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[12px] font-medium text-ink">{project.name}</span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[9.5px] text-subtle">
              {project.sourceType === 'local' ? (
                <>
                  <FolderOpen className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{project.installDirectory}</span>
                  <span className="rounded border border-line px-1 font-mono text-[8px] uppercase">local</span>
                </>
              ) : (
                <>
                  <GitBranch className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{repositoryLabel(project.repositoryUrl)}</span>
                  <span className="text-subtle/40">·</span>
                  <span className="font-mono">{project.branch}</span>
                </>
              )}
            </div>
          </div>
        </div>
      </td>
      <td className="px-3 py-2.5">
        <StatusBadge status={project.runtime.status} />
      </td>
      <td className="px-3 py-2.5 font-mono text-[10px] text-subtle">
        {project.runtime.pid ?? '-'}
      </td>
      <td className="px-3 py-2.5 font-mono text-[10px] text-muted">
        {formatCpu(project.runtime.cpuPercent)}
      </td>
      <td className="px-3 py-2.5 font-mono text-[10px] text-muted">
        {formatBytes(project.runtime.memoryBytes)}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 text-[10px] text-subtle">
        {project.lastDeployedAt ? relativeTime(project.lastDeployedAt) : 'Never'}
      </td>
      <td className="px-2 py-1.5" onClick={(event) => event.stopPropagation()}>
        <ProjectActions project={project} />
      </td>
    </tr>
  );
}

function ProjectMobileRow({
  project,
  navigate,
}: {
  project: ProjectDto;
  navigate: ReturnType<typeof useNavigate>;
}) {
  return (
    <div
      className="cursor-pointer p-3.5"
      onClick={() => navigate(`/projects/${project.id}`)}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-elevated font-mono text-[9px] uppercase text-muted">
            {project.name.slice(0, 2)}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-medium text-ink">{project.name}</div>
            <div className="mt-0.5 flex items-center gap-1 text-[9.5px] text-subtle">
              {project.sourceType === 'local' ? (
                <>
                  <FolderOpen className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{project.installDirectory}</span>
                </>
              ) : (
                <>
                  <GitBranch className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{repositoryLabel(project.repositoryUrl)}</span>
                </>
              )}
            </div>
          </div>
        </div>
        <StatusBadge status={project.runtime.status} />
      </div>
      <div className="mt-3 flex items-center justify-between">
        <div className="flex gap-3 font-mono text-[9.5px] text-subtle">
          <span>PID {project.runtime.pid ?? '-'}</span>
          <span>CPU {formatCpu(project.runtime.cpuPercent)}</span>
          <span>{formatBytes(project.runtime.memoryBytes)}</span>
        </div>
        <div onClick={(event) => event.stopPropagation()}>
          <ProjectActions project={project} />
        </div>
      </div>
    </div>
  );
}

function MetricBar({
  icon: Icon,
  label,
  value,
  text,
  detail,
}: {
  icon: typeof Cpu;
  label: string;
  value: number;
  text: string;
  detail: string;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[10.5px] text-muted">
          <Icon className="h-3 w-3 text-subtle" />
          {label}
        </div>
        <span className="font-mono text-[10.5px] text-ink">{text}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.05]">
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-700',
            value > 85 ? 'bg-danger' : value > 65 ? 'bg-warning' : 'bg-accent/80',
          )}
          style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        />
      </div>
      <div className="mt-1 font-mono text-[9px] text-subtle">{detail}</div>
    </div>
  );
}

function MiniStat({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Cpu;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-md border border-line/70 bg-white/[0.012] px-2.5 py-2">
      <div className="flex items-center gap-1 text-[9px] uppercase tracking-[0.05em] text-subtle">
        <Icon className="h-2.5 w-2.5" />
        {label}
      </div>
      <div className="mt-1 truncate font-mono text-[10px] text-muted">{value}</div>
    </div>
  );
}

function OverviewSkeleton() {
  return (
    <div>
      <div className="mb-6">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="mt-3 h-7 w-40" />
        <Skeleton className="mt-3 h-3 w-80" />
      </div>
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4 2xl:grid-cols-8">
        {Array.from({ length: 8 }).map((_, index) => (
          <Skeleton key={index} className="h-[104px] rounded-lg" />
        ))}
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_330px]">
        <Skeleton className="h-[420px] rounded-lg" />
        <div className="space-y-4">
          <Skeleton className="h-[280px] rounded-lg" />
          <Skeleton className="h-[180px] rounded-lg" />
        </div>
      </div>
    </div>
  );
}
