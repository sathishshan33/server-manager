import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Eye,
  GitCommitHorizontal,
  Rocket,
  RotateCcw,
  Search,
} from 'lucide-react';
import type { DeploymentDto, DeploymentStatus } from '@server-manager/shared';
import { DeploymentLogDialog } from '@/components/deployments/deployment-log-dialog';
import { DeploymentStatusBadge } from '@/components/deployments/deployment-status';
import { DeployDialog } from '@/components/projects/deploy-dialog';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useAllDeployments, useProject } from '@/hooks/use-queries';
import { cn, compactHash, relativeTime } from '@/lib/utils';

const FILTERS: Array<{ value: 'all' | DeploymentStatus; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'success', label: 'Successful' },
  { value: 'failed', label: 'Failed' },
  { value: 'running', label: 'Running' },
];

export function DeploymentsPanel() {
  const deployments = useAllDeployments();
  const navigate = useNavigate();
  const [filter, setFilter] = React.useState<'all' | DeploymentStatus>('all');
  const [search, setSearch] = React.useState('');
  const [selectedDeployment, setSelectedDeployment] = React.useState<string | null>(null);
  const [redeploy, setRedeploy] = React.useState<{ projectId: string; commitHash: string } | null>(
    null,
  );

  const list = deployments.data ?? [];
  const filtered = list.filter((deployment) => {
    if (filter !== 'all' && deployment.status !== filter) return false;
    const needle = search.trim().toLowerCase();
    if (!needle) return true;
    return (
      (deployment.projectName ?? '').toLowerCase().includes(needle) ||
      (deployment.commitMessage ?? '').toLowerCase().includes(needle) ||
      (deployment.commitHash ?? '').toLowerCase().includes(needle)
    );
  });

  return (
    <div>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1 rounded-lg border border-line bg-panel/60 p-1">
          {FILTERS.map((entry) => (
            <button
              key={entry.value}
              type="button"
              onClick={() => setFilter(entry.value)}
              className={cn(
                'rounded-[5px] px-2.5 py-1 text-[11px] font-medium transition-colors',
                filter === entry.value ? 'bg-elevated text-ink' : 'text-subtle hover:text-muted',
              )}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-[280px] sm:flex-none">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-subtle" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search deployments"
              className="h-8 pl-8 text-[12px]"
            />
          </div>
          <Button variant="outline" size="sm" onClick={() => void deployments.refetch()}>
            <RotateCcw className={cn('h-3.5 w-3.5', deployments.isFetching && 'animate-spin')} />
            Refresh
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-line bg-panel/50">
        {deployments.isPending ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton key={index} className="h-12" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Rocket}
            title={list.length === 0 ? 'No deployments yet' : 'No deployments match'}
            description={
              list.length === 0
                ? 'Open a project and deploy it. Deployment progress will be recorded here.'
                : 'Try a different status filter or search.'
            }
          />
        ) : (
          <>
            <div className="divide-y divide-line/50 md:hidden">
              {filtered.map((deployment: DeploymentDto) => (
                <div key={deployment.id} className="p-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <button
                        type="button"
                        className="max-w-full truncate text-left text-[12px] font-medium text-ink"
                        onClick={() =>
                          navigate(`/projects/${deployment.projectId}?tab=deployments`)
                        }
                      >
                        {deployment.projectName ?? 'Project'}
                      </button>
                      <div className="mt-0.5 font-mono text-[9px] text-subtle">
                        {deployment.branch} · {deployment.trigger}
                      </div>
                    </div>
                    <DeploymentStatusBadge status={deployment.status} />
                  </div>
                  <div className="mt-2 flex min-w-0 items-center gap-2 rounded-[3px] border border-line/60 bg-[#0a0c0f]/60 px-2 py-1.5">
                    <span className="shrink-0 font-mono text-[9.5px] text-muted">
                      {compactHash(deployment.commitHash)}
                    </span>
                    <span className="truncate text-[10px] text-subtle">
                      {deployment.commitMessage ?? 'No commit message'}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[9px] text-subtle">
                      <span>{relativeTime(deployment.startedAt)}</span>
                      <span>
                        {deployment.durationMs !== null
                          ? `${(deployment.durationMs / 1000).toFixed(1)}s`
                          : '-'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setSelectedDeployment(deployment.id)}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Logs
                      </Button>
                      {deployment.commitHash && deployment.branch !== 'local' ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setRedeploy({
                              projectId: deployment.projectId,
                              commitHash: deployment.commitHash as string,
                            })
                          }
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Redeploy
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[820px] text-left">
                <thead>
                  <tr className="border-b border-line text-[9.5px] uppercase tracking-[0.07em] text-subtle">
                    <th className="px-4 py-2.5 font-medium">Project</th>
                    <th className="px-3 py-2.5 font-medium">Commit</th>
                    <th className="px-3 py-2.5 font-medium">Status</th>
                    <th className="px-3 py-2.5 font-medium">Trigger</th>
                    <th className="px-3 py-2.5 font-medium">Started</th>
                    <th className="px-3 py-2.5 font-medium">Duration</th>
                    <th className="px-4 py-2.5 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((deployment: DeploymentDto) => (
                    <tr key={deployment.id} className="border-b border-line/50 last:border-b-0">
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          className="text-left text-[11.5px] font-medium text-ink hover:text-accent"
                          onClick={() =>
                            navigate(`/projects/${deployment.projectId}?tab=deployments`)
                          }
                        >
                          {deployment.projectName ?? 'Project'}
                        </button>
                        <div className="mt-0.5 font-mono text-[9px] text-subtle">
                          {deployment.branch}
                        </div>
                      </td>
                      <td className="max-w-[280px] px-3 py-3">
                        <div className="flex items-start gap-2">
                          <GitCommitHorizontal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-subtle/60" />
                          <div className="min-w-0">
                            <div className="font-mono text-[10px] text-muted">
                              {compactHash(deployment.commitHash)}
                            </div>
                            <div className="mt-0.5 truncate text-[10px] text-subtle">
                              {deployment.commitMessage ?? 'No commit message'}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <DeploymentStatusBadge status={deployment.status} />
                      </td>
                      <td className="px-3 py-3 text-[10px] capitalize text-subtle">
                        {deployment.trigger}
                      </td>
                      <td className="px-3 py-3 font-mono text-[9.5px] text-subtle">
                        {relativeTime(deployment.startedAt)}
                      </td>
                      <td className="px-3 py-3 font-mono text-[9.5px] text-subtle">
                        {deployment.durationMs !== null
                          ? `${(deployment.durationMs / 1000).toFixed(1)}s`
                          : '-'}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setSelectedDeployment(deployment.id)}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Logs
                          </Button>
                          {deployment.commitHash && deployment.branch !== 'local' ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setRedeploy({
                                  projectId: deployment.projectId,
                                  commitHash: deployment.commitHash as string,
                                })
                              }
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              Redeploy
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <DeploymentLogDialog
        deploymentId={selectedDeployment}
        open={selectedDeployment !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedDeployment(null);
        }}
        onRedeploy={(deployment) => {
          if (deployment.commitHash && deployment.branch !== 'local') {
            setRedeploy({ projectId: deployment.projectId, commitHash: deployment.commitHash });
          }
        }}
      />

      <GlobalRedeployDialog
        selection={redeploy}
        onClose={() => setRedeploy(null)}
      />
    </div>
  );
}

function GlobalRedeployDialog({
  selection,
  onClose,
}: {
  selection: { projectId: string; commitHash: string } | null;
  onClose: () => void;
}) {
  const project = useProject(selection?.projectId);
  if (!selection || !project.data) return null;
  return (
    <DeployDialog
      project={project.data}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      commitHash={selection.commitHash}
    />
  );
}
