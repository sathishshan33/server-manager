import {
  Activity,
  Clock3,
  Cpu,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  MemoryStick,
  Network,
  Play,
  RotateCcw,
  ServerCog,
  Square,
  Terminal,
} from 'lucide-react';
import type { ProjectDto } from '@server-manager/shared';
import { DeploymentStatusBadge } from '@/components/deployments/deployment-status';
import { ManualExecutionsRunner } from '@/components/projects/manual-executions-runner';
import { StatusBadge } from '@/components/projects/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useProjectLifecycleAction } from '@/hooks/use-project-actions';
import { useActiveTasks, useProjectDeployments } from '@/hooks/use-queries';
import {
  compactHash,
  formatBytes,
  formatCpu,
  formatUptime,
  relativeTime,
  repositoryLabel,
} from '@/lib/utils';

export function ProjectOverviewTab({
  project,
  onTabChange,
}: {
  project: ProjectDto;
  onTabChange: (tab: string) => void;
}) {
  const deployments = useProjectDeployments(project.id);
  const activeTasks = useActiveTasks();
  const action = useProjectLifecycleAction();
  const runtime = project.runtime;
  const runnerRuntimes = runtime.runners ?? [];
  const serverBusy = Boolean(
    activeTasks.data?.deployments.some((d) => d.projectId === project.id) ||
      activeTasks.data?.projectActions.some((a) => a.projectId === project.id),
  );

  const cards = [
    {
      label: 'Status',
      value: runtime.status.charAt(0).toUpperCase() + runtime.status.slice(1),
      icon: Activity,
      sub: runtime.autoRestartScheduled ? 'restart scheduled' : runtime.lastExitSignal ?? 'process state',
    },
    { label: 'PID', value: runtime.pid ?? '-', icon: ServerCog, sub: runtime.sessionId ? 'managed child' : 'no process' },
    { label: 'CPU', value: formatCpu(runtime.cpuPercent), icon: Cpu, sub: `${runtime.processCount} processes` },
    { label: 'Memory', value: formatBytes(runtime.memoryBytes), icon: MemoryStick, sub: 'resident set size' },
    { label: 'Uptime', value: formatUptime(runtime.uptimeSeconds), icon: Clock3, sub: `${runtime.restartCount} restarts` },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
        {cards.map((card) => (
          <div key={card.label} className="rounded-lg border border-line bg-panel/60 p-3.5">
            <div className="flex items-center justify-between">
              <span className="text-[9.5px] uppercase tracking-[0.07em] text-subtle">{card.label}</span>
              <card.icon className="h-3.5 w-3.5 text-subtle/60" strokeWidth={1.7} />
            </div>
            <div className="stat-value mt-2.5 truncate font-mono text-[19px] font-medium leading-none text-ink">
              {card.value}
            </div>
            <div className="mt-1.5 truncate text-[9.5px] text-subtle">{card.sub}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-line/70 pb-3.5">
            <CardTitle>Runtime</CardTitle>
            <Button variant="ghost" size="sm" onClick={() => onTabChange('configuration')}>
              <Terminal className="h-3.5 w-3.5" />
              Edit commands
            </Button>
          </CardHeader>
          <CardContent className="space-y-0 p-0">
            {project.sourceType === 'git' ? (
              <>
                <DetailRow icon={GitBranch} label="Repository" value={repositoryLabel(project.repositoryUrl)} mono />
                <DetailRow icon={GitCommitHorizontal} label="Branch / commit" value={`${project.branch} · ${compactHash(project.lastCommitHash)}`} mono />
                <DetailRow icon={GitCommitHorizontal} label="Last commit" value={project.lastCommitMessage ?? 'Not deployed yet'} />
              </>
            ) : (
              <>
                <DetailRow icon={FolderOpen} label="Source" value="Local folder (no clone or pull)" />
                {project.lastCommitHash ? (
                  <DetailRow icon={GitCommitHorizontal} label="Git snapshot" value={`${compactHash(project.lastCommitHash)} · ${project.lastCommitMessage ?? ''}`} mono />
                ) : null}
              </>
            )}
            <DetailRow icon={Network} label="Working directory" value={project.installDirectory} mono />
            <DetailRow label="Port" value={project.port ? String(project.port) : 'Not configured'} mono />
            {project.dependencies.length > 0 ? (
              <DetailRow
                label="Dependencies"
                value={project.dependencies
                  .map((dep) =>
                    dep.kind === 'project'
                      ? `project:${dep.label || dep.target}`
                      : `systemd:${dep.target}`,
                  )
                  .join(', ')}
                mono
              />
            ) : null}
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader className="border-b border-line/70 pb-3.5">
              <CardTitle>Process supervision</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 p-4 sm:grid-cols-2">
              <InfoPair label="Started" value={runtime.startedAt ? new Date(runtime.startedAt).toLocaleString() : '-'} />
              <InfoPair label="Session" value={runtime.sessionId ? runtime.sessionId.slice(0, 8) : '-'} mono />
              <InfoPair label="Restart policy" value={project.restartPolicy.replace('-', ' ')} />
              <InfoPair label="Restart limit" value={String(project.maxRestarts)} />
              <InfoPair label="Last exit code" value={runtime.lastExitCode === null ? '-' : String(runtime.lastExitCode)} mono />
              <InfoPair label="Last signal" value={runtime.lastExitSignal ?? '-'} mono />
              <div className="sm:col-span-2">
                <div className="mb-1.5 text-[9px] uppercase tracking-[0.07em] text-subtle">
                  Runners ({runnerRuntimes.length})
                </div>
                <div className="space-y-1.5">
                  {runnerRuntimes.length === 0 ? (
                    <div className="rounded border border-dashed border-line px-2.5 py-2 text-[10.5px] text-subtle">
                      No runners configured.
                    </div>
                  ) : (
                    runnerRuntimes.map((runner, index) => {
                      const isRunnerActive =
                        runner.status === 'running' || runner.status === 'starting';
                      const isRunnerBusy =
                        runner.status === 'starting' ||
                        runner.status === 'stopping' ||
                        serverBusy;
                      return (
                        <div
                          key={runner.runnerId}
                          className="rounded border border-accent/25 bg-accent/[0.04] px-2.5 py-2"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[9px] text-subtle">
                              {String(index + 1).padStart(2, '0')}
                            </span>
                            <span className="truncate text-[10.5px] font-medium text-ink">
                              {runner.label}
                            </span>
                            {runner.port ? (
                              <span className="font-mono text-[9px] text-subtle">
                                :{runner.port}
                              </span>
                            ) : null}
                            <StatusBadge status={runner.status} />
                            <div className="ml-auto flex shrink-0 items-center gap-1">
                              {!isRunnerActive ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-6 px-2 text-[10px]"
                                  disabled={action.isPending || isRunnerBusy}
                                  onClick={() =>
                                    action.mutate({
                                      projectId: project.id,
                                      action: 'start',
                                      runnerIds: [runner.runnerId],
                                    })
                                  }
                                >
                                  <Play className="h-2.5 w-2.5" />
                                  Start
                                </Button>
                              ) : (
                                <>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 px-2 text-[10px]"
                                    disabled={action.isPending || isRunnerBusy}
                                    onClick={() =>
                                      action.mutate({
                                        projectId: project.id,
                                        action: 'restart',
                                        runnerIds: [runner.runnerId],
                                      })
                                    }
                                  >
                                    <RotateCcw className="h-2.5 w-2.5" />
                                    Restart
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-6 px-2 text-[10px] text-danger hover:text-danger"
                                    disabled={action.isPending || isRunnerBusy}
                                    onClick={() =>
                                      action.mutate({
                                        projectId: project.id,
                                        action: 'stop',
                                        runnerIds: [runner.runnerId],
                                      })
                                    }
                                  >
                                    <Square className="h-2.5 w-2.5" />
                                    Stop
                                  </Button>
                                </>
                              )}
                            </div>
                          </div>
                          <code className="mt-1 block overflow-x-auto whitespace-nowrap font-mono text-[10px] text-subtle">
                            {runner.command}
                          </code>
                          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[9px] text-subtle">
                            <span>PID {runner.pid ?? '-'}</span>
                            <span>CPU {formatCpu(runner.cpuPercent)}</span>
                            <span>RAM {formatBytes(runner.memoryBytes)}</span>
                            <span>Uptime {formatUptime(runner.uptimeSeconds)}</span>
                            {runner.workingDirectory ? (
                              <span>in /{runner.workingDirectory}</span>
                            ) : null}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
              {project.executions.length > 0 ? (
                <div className="sm:col-span-2">
                  <div className="mb-1.5 text-[9px] uppercase tracking-[0.07em] text-subtle">
                    Deployment Executions
                  </div>
                  <div className="space-y-1.5">
                    {project.executions.map((execution, index) => (
                      <div
                        key={execution.id}
                        className="rounded border border-line bg-[#080a0c] px-2.5 py-2"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[9px] text-subtle">
                            {String(index + 1).padStart(2, '0')}
                          </span>
                          <span className="truncate text-[10.5px] text-muted">
                            {execution.label}
                          </span>
                        </div>
                        <code className="mt-1 block overflow-x-auto whitespace-nowrap font-mono text-[10px] text-subtle">
                          {execution.command}
                        </code>
                        {execution.workingDirectory ? (
                          <div className="mt-1 truncate font-mono text-[9px] text-subtle/70">
                            in /{execution.workingDirectory}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
              {project.manualExecutions?.length > 0 ? (
                <div className="sm:col-span-2">
                  <div className="mb-1.5 text-[9px] uppercase tracking-[0.07em] text-subtle">
                    Manual Executions
                  </div>
                  <ManualExecutionsRunner project={project} />
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>

      <Card className="overflow-hidden">
        <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-line/70 pb-3.5">
          <div>
            <CardTitle>Recent deployments</CardTitle>
            <p className="mt-0.5 text-[10px] text-subtle">
              Last deployed {project.lastDeployedAt ? relativeTime(project.lastDeployedAt) : 'never'}.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => onTabChange('deployments')}>
            View all
          </Button>
        </CardHeader>
        <div className="divide-y divide-line/50">
          {deployments.data?.length ? (
            deployments.data.slice(0, 4).map((deployment) => (
              <div key={deployment.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-subtle" />
                <span className="font-mono text-[10px] text-muted">{compactHash(deployment.commitHash)}</span>
                <span className="min-w-0 flex-1 truncate text-[11px] text-muted">
                  {deployment.commitMessage ?? 'No commit message'}
                </span>
                <DeploymentStatusBadge status={deployment.status} />
                <span className="font-mono text-[9px] text-subtle">{relativeTime(deployment.startedAt)}</span>
              </div>
            ))
          ) : (
            <div className="px-4 py-8 text-center text-[11px] text-subtle">
              No deployments yet. Deploy from the actions above.
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

function DetailRow({
  icon: Icon,
  label,
  value,
  mono,
}: {
  icon?: typeof GitBranch;
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-start gap-3 border-b border-line/50 px-4 py-2.5 last:border-b-0">
      {Icon ? <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-subtle/60" /> : <span className="w-3.5 shrink-0" />}
      <span className="w-[130px] shrink-0 text-[10px] text-subtle">{label}</span>
      <span
        className={`min-w-0 flex-1 break-all text-[11px] text-muted ${mono ? 'font-mono text-[10px]' : ''}`}
      >
        {value}
      </span>
    </div>
  );
}

function InfoPair({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <div className="text-[9px] uppercase tracking-[0.07em] text-subtle">{label}</div>
      <div className={`mt-1 truncate text-[11px] text-muted ${mono ? 'font-mono text-[10px]' : ''}`}>
        {value}
      </div>
    </div>
  );
}
