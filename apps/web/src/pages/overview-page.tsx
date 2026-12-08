import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  Boxes,
  Clock3,
  Cpu,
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
import { PageHeader } from '@/components/layout/page-header';
import { AddProjectDialog } from '@/components/projects/project-form';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useOverview } from '@/hooks/use-queries';
import { cn, formatBytes, formatCpu, formatUptime } from '@/lib/utils';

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
  const { stats, system, daemon, firewall, projects } = data;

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
        description="Host health, daemon status, and project summary."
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

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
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
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
            <CardTitle>Host &amp; daemon</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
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
            <div className="rounded-md border border-line/70 bg-[#0a0c0f] px-3 py-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      firewall.bridgeConnected
                        ? 'bg-success shadow-[0_0_7px_rgba(94,234,212,0.5)]'
                        : 'bg-danger',
                    )}
                  />
                  <span className="text-[10.5px] font-medium text-muted">
                    server-manager-ufw service
                  </span>
                </div>
                <span className="font-mono text-[9px] text-subtle">
                  {firewall.pid !== null ? `pid ${firewall.pid}` : 'offline'}
                </span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[9px] text-subtle">
                <span>
                  {!firewall.bridgeConnected
                    ? 'Bridge offline'
                    : !firewall.ufwInstalled
                      ? 'UFW not installed'
                      : firewall.ufwActive
                        ? 'UFW active'
                        : 'UFW inactive'}
                </span>
                <span className="text-right">
                  RAM {firewall.memoryBytes !== null ? formatBytes(firewall.memoryBytes) : '-'}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>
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
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-[190px] rounded-lg" />
        <Skeleton className="h-[240px] rounded-lg" />
      </div>
    </div>
  );
}
