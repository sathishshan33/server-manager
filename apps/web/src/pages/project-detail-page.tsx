import * as React from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Settings2,
  TriangleAlert,
} from 'lucide-react';
import { ProjectActions } from '@/components/projects/project-actions';
import { ProjectConfigurationTab } from '@/components/projects/project-configuration-tab';
import { ProjectDeploymentsTab } from '@/components/projects/project-deployments-tab';
import { ProjectFilesTab } from '@/components/projects/project-files-tab';
import { ProjectMonitoringTab } from '@/components/projects/project-monitoring-tab';
import { ProjectOverviewTab } from '@/components/projects/project-overview-tab';
import { ProjectReadmeTab } from '@/components/projects/project-readme-tab';
import { StatusBadge } from '@/components/projects/status-badge';
import { LogViewer } from '@/components/logs/log-viewer';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useProject } from '@/hooks/use-queries';
import { relativeTime, repositoryLabel } from '@/lib/utils';

const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'readme', label: 'README' },
  { value: 'files', label: 'Files' },
  { value: 'deployments', label: 'Deployments' },
  { value: 'logs', label: 'Logs' },
  { value: 'configuration', label: 'Configuration' },
  { value: 'monitoring', label: 'Monitoring' },
] as const;

type TabValue = (typeof TABS)[number]['value'];

export function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const project = useProject(id);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const requested = searchParams.get('tab') as TabValue | null;
  const tab = TABS.some((entry) => entry.value === requested) ? (requested as TabValue) : 'overview';

  const setTab = React.useCallback(
    (value: string) => {
      const next = new URLSearchParams(searchParams);
      next.set('tab', value);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  if (project.isPending) return <ProjectSkeleton />;

  if (project.isError || !project.data) {
    return (
      <div className="rounded-lg border border-line bg-panel/50">
        <EmptyState
          icon={TriangleAlert}
          title="Project not found"
          description="It may have been deleted, or the link is invalid."
          action={
            <Button variant="secondary" size="sm" onClick={() => navigate('/projects')}>
              Back to projects
            </Button>
          }
        />
      </div>
    );
  }

  const data = project.data;

  return (
    <div className="animate-fade-in">
      <div className="mb-5">
        <Link
          to="/projects"
          className="mb-4 inline-flex items-center gap-1.5 text-[10.5px] text-subtle transition-colors hover:text-muted"
        >
          <ArrowLeft className="h-3 w-3" />
          All projects
        </Link>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-elevated font-mono text-[10px] uppercase text-muted">
                {data.name.slice(0, 2)}
              </div>
              <h1 className="text-[24px] font-semibold leading-tight tracking-[-0.03em] text-ink">
                {data.name}
              </h1>
              <StatusBadge status={data.runtime.status} />
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[10.5px] text-subtle">
              <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                {data.sourceType === 'local' ? (
                  <FolderOpen className="h-3 w-3 shrink-0" />
                ) : (
                  <GitBranch className="h-3 w-3 shrink-0" />
                )}
                <span className="break-all">
                  {data.sourceType === 'local' ? data.installDirectory : repositoryLabel(data.repositoryUrl)}
                </span>
              </span>
              {data.sourceType === 'git' ? (
                <span className="font-mono text-subtle/50">{data.branch}</span>
              ) : (
                <span className="rounded border border-line px-1 font-mono text-[8px] uppercase">
                  local
                </span>
              )}
              <span className="text-subtle/40">·</span>
              <span>
                {data.lastDeployedAt
                  ? `Deployed ${relativeTime(data.lastDeployedAt)}`
                  : 'Never deployed'}
              </span>
              {data.runtime.startedAt ? (
                <>
                  <span className="text-subtle/40">·</span>
                  <span>PID {data.runtime.pid ?? '-'}</span>
                </>
              ) : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ProjectActions
              project={data}
              variant="buttons"
              onLogs={() => setTab('logs')}
              onSettings={() => setTab('configuration')}
            />
          </div>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <div className="sm:hidden">
          <Select value={tab} onValueChange={setTab}>
            <SelectTrigger className="h-9 w-full bg-panel">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TABS.map((entry) => (
                <SelectItem key={entry.value} value={entry.value}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="hidden sm:block">
          <TabsList>
            {TABS.map((entry) => (
              <TabsTrigger key={entry.value} value={entry.value}>
                {entry.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <TabsContent value="overview">
          <ProjectOverviewTab project={data} onTabChange={setTab} />
        </TabsContent>
        <TabsContent value="readme">
          <ProjectReadmeTab project={data} />
        </TabsContent>
        <TabsContent value="files">
          <ProjectFilesTab project={data} />
        </TabsContent>
        <TabsContent value="deployments">
          <ProjectDeploymentsTab project={data} />
        </TabsContent>
        <TabsContent value="logs">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-[14px] font-medium text-ink">Live output</h2>
                <p className="mt-1 text-[11px] text-subtle">
                  Streamed from the process&apos;s stdout and stderr, persisted to disk.
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setTab('monitoring')}>
                <Settings2 className="h-3.5 w-3.5" />
                Resource history
              </Button>
            </div>
            <LogViewer
              projectId={data.id}
              projectName={data.name}
              runners={data.runners}
              heightClassName="h-[540px]"
            />
          </div>
        </TabsContent>
        <TabsContent value="configuration">
          <ProjectConfigurationTab project={data} />
        </TabsContent>
        <TabsContent value="monitoring">
          <ProjectMonitoringTab project={data} />
        </TabsContent>
      </Tabs>

      <div className="mt-6 flex items-center justify-between border-t border-line/60 pt-4 text-[9.5px] text-subtle">
        <span className="min-w-0 break-all font-mono">
          {data.installDirectory}
        </span>
        <a
          href={`/projects/${data.id}`}
          className="inline-flex items-center gap-1 hover:text-muted"
          onClick={(event) => event.preventDefault()}
        >
          Project ID {data.id.slice(0, 8)}
          <ExternalLink className="h-2.5 w-2.5" />
        </a>
      </div>
    </div>
  );
}

function ProjectSkeleton() {
  return (
    <div>
      <Skeleton className="mb-4 h-3 w-24" />
      <div className="flex items-center gap-3">
        <Skeleton className="h-10 w-10" />
        <div>
          <Skeleton className="h-7 w-52" />
          <Skeleton className="mt-3 h-3 w-80" />
        </div>
      </div>
      <div className="mt-6 flex gap-2">
        {Array.from({ length: 5 }).map((_, index) => (
          <Skeleton key={index} className="h-8 w-20" />
        ))}
      </div>
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {Array.from({ length: 5 }).map((_, index) => (
          <Skeleton key={index} className="h-[100px]" />
        ))}
      </div>
      <Skeleton className="mt-4 h-[300px]" />
    </div>
  );
}
