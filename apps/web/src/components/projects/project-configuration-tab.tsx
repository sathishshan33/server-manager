import * as React from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  RefreshCw,
  Square,
  Trash2,
} from 'lucide-react';
import type { ProjectDto } from '@server-manager/shared';
import { ProjectForm } from '@/components/projects/project-form';
import { DeleteProjectDialog } from '@/components/projects/delete-project-dialog';
import { ManualExecutionsRunner } from '@/components/projects/manual-executions-runner';
import { SectionCard } from '@/components/projects/section-card';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useGitBranches, useGitStatus } from '@/hooks/use-queries';
import { useProjectLifecycleAction, useUpdateProject } from '@/hooks/use-project-actions';
import { compactHash, relativeTime } from '@/lib/utils';

export function ProjectConfigurationTab({ project }: { project: ProjectDto }) {
  const navigate = useNavigate();
  const update = useUpdateProject();
  const action = useProjectLifecycleAction();
  const gitStatus = useGitStatus(project.id);
  const branches = useGitBranches(project.id);
  const [deleteProcessOpen, setDeleteProcessOpen] = React.useState(false);

  const status = gitStatus.data;

  return (
    <div className="space-y-4">
      <SectionCard
        collapsible
        defaultOpen={false}
        title={project.sourceType === 'local' ? 'Source folder' : 'Git state'}
        description={
          project.sourceType === 'local'
            ? 'This project runs directly from an existing folder. Deployments do not clone, fetch, or pull Git changes.'
            : 'Read directly from the working tree. Deploys verify origin and refuse to discard local changes unless explicitly forced.'
        }
        actions={
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => void gitStatus.refetch()}
            aria-label="Refresh source state"
          >
            <RefreshCw className={gitStatus.isFetching ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          </Button>
        }
      >
        {project.sourceType === 'local' ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <GitCell icon={FolderOpen} label="Project directory" value={project.installDirectory} mono />
              <GitCell
                icon={GitBranch}
                label="Git metadata"
                value={
                  status?.isRepo
                    ? `${status.branch} · ${compactHash(status.commitHash)}`
                    : 'Not a Git repository'
                }
                mono
              />
              <GitCell icon={Check} label="Deploy mode" value="Local folder (read-only Git)" />
            </div>
            <p className="text-[10px] leading-5 text-subtle">
              Update the folder contents through your own Git workflow before deploying.
              {project.lastDeployedAt ? ` Last deployed ${relativeTime(project.lastDeployedAt)}.` : ''}
            </p>
          </>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <GitCell icon={GitBranch} label="Branch" value={status?.branch ?? project.branch} mono />
              <GitCell
                icon={GitCommitHorizontal}
                label="Commit"
                value={status?.commitHash ? compactHash(status.commitHash) : project.lastCommitHash ? compactHash(project.lastCommitHash) : '-'}
                mono
              />
              <GitCell
                icon={Check}
                label="Working tree"
                value={
                  status?.isRepo
                    ? status.dirty
                      ? `${status.files.length} changed`
                      : 'Clean'
                    : 'Not cloned'
                }
                danger={Boolean(status?.dirty)}
              />
              <GitCell label="Ahead / behind" value={status ? `↑${status.ahead} ↓${status.behind}` : '-'} mono />
            </div>
            {status?.dirty ? (
              <div className="rounded-md border border-warning/20 bg-warning/[0.04] px-3 py-2.5">
                <div className="flex items-center gap-1.5 text-[10.5px] font-medium text-warning">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Local changes present
                </div>
                <div className="mt-1.5 max-h-28 space-y-0.5 overflow-y-auto font-mono text-[9.5px] text-subtle">
                  {status.files.slice(0, 30).map((file) => (
                    <div key={file} className="truncate">{file}</div>
                  ))}
                </div>
              </div>
            ) : null}
            <p className="text-[10px] text-subtle">
              Last observed commit: {status?.commitMessage ?? project.lastCommitMessage ?? 'not deployed yet'}
              {project.lastDeployedAt ? ` · deployed ${relativeTime(project.lastDeployedAt)}` : ''}
            </p>
          </>
        )}
      </SectionCard>

      {project.manualExecutions?.length > 0 ? (
        <SectionCard
          collapsible
          defaultOpen={false}
          badge={
            <span className="rounded border border-line bg-white/[0.04] px-1.5 py-px font-mono text-[9px] text-subtle">
              {project.manualExecutions.length}
            </span>
          }
          title="Run manual executions"
          description="Trigger saved manual commands on demand. Save any configuration edits below before running newly added or changed commands."
        >
          <ManualExecutionsRunner project={project} />
        </SectionCard>
      ) : null}

      <div>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-[14px] font-medium text-ink">Configuration</h2>
            <p className="mt-1 text-[11px] text-subtle">
              Changes apply to the next start or deployment. Running processes keep their current
              environment until restarted.
            </p>
          </div>
        </div>
        <ProjectForm
          key={project.updatedAt}
          project={project}
          branchOptions={project.sourceType === 'git' ? branches.data ?? [] : []}
          submitLabel="Save changes"
          isSubmitting={update.isPending}
          onSubmit={async (input) => {
            await update.mutateAsync({ projectId: project.id, input });
          }}
        />
      </div>

      <SectionCard
        collapsible
        defaultOpen={false}
        title="Danger zone"
        description={`Project files live at ${project.installDirectory}. Actions here are not reversible without a backup.`}
        className="border-danger/15 bg-danger/[0.015]"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-muted">
              <Square className="h-3 w-3 text-subtle" />
              Delete application process
            </div>
            <p className="mt-0.5 max-w-lg text-[10.5px] leading-5 text-subtle">
              Stops the running process and marks the project stopped. Configuration, project files,
              and logs are kept.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDeleteProcessOpen(true)}
            disabled={action.isPending}
          >
            <Square className="h-3.5 w-3.5" />
            Stop process
          </Button>
        </div>
        <div className="h-px bg-line/70" />
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-danger/90">
              <Trash2 className="h-3 w-3" />
              Delete project
            </div>
            <p className="mt-0.5 max-w-lg text-[10.5px] leading-5 text-subtle">
              Removes the project from Server-manager. You can optionally delete the installation directory
              after typing the exact project name.
            </p>
          </div>
          <DeleteProjectDialog
            project={project}
            trigger={
              <Button variant="destructive" size="sm">
                <Trash2 className="h-3.5 w-3.5" />
                Delete project
              </Button>
            }
            onDeleted={() => navigate('/projects', { replace: true })}
          />
        </div>
      </SectionCard>

      <AlertDialog open={deleteProcessOpen} onOpenChange={setDeleteProcessOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop this application process?</AlertDialogTitle>
            <AlertDialogDescription>
              Server-manager sends SIGTERM to the managed process group and waits up to{' '}
              {project.stopTimeoutMs / 1000}s before SIGKILL. The project configuration and repository
              stay intact.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                action.mutate({ projectId: project.id, action: 'deleteProcess' });
                setDeleteProcessOpen(false);
              }}
            >
              Stop process
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function GitCell({
  icon: Icon,
  label,
  value,
  mono,
  danger,
}: {
  icon?: typeof GitBranch;
  label: string;
  value: string;
  mono?: boolean;
  danger?: boolean;
}) {
  return (
    <div className="rounded-md border border-line/70 bg-[#0a0c0f]/60 px-3 py-2.5">
      <div className="flex items-center gap-1.5 text-[8.5px] uppercase tracking-[0.07em] text-subtle">
        {Icon ? <Icon className="h-2.5 w-2.5" /> : null}
        {label}
      </div>
      <div
        className={`mt-1.5 truncate text-[11px] ${danger ? 'text-danger' : 'text-muted'} ${
          mono ? 'font-mono text-[10px]' : ''
        }`}
      >
        {value}
      </div>
    </div>
  );
}
