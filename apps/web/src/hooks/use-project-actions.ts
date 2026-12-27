import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  DeploymentDto,
  OverviewResponse,
  ProjectDto,
  ProjectRunnerActionItemResult,
  ProjectStartResult,
  ProjectUpdateInput,
} from '@server-manager/shared';
import { api, ApiError } from '@/lib/api';

function getErrorMessage(error: unknown): string {
  return error instanceof ApiError || error instanceof Error
    ? error.message
    : 'Something went wrong';
}

function orderProjects<T extends { id: string }>(projects: T[], ids: string[]): T[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const ordered: T[] = [];
  for (const id of ids) {
    const project = byId.get(id);
    if (project) ordered.push(project);
  }
  const known = new Set(ids);
  for (const project of projects) {
    if (!known.has(project.id)) ordered.push(project);
  }
  return ordered;
}

export function syncProjectCaches(queryClient: ReturnType<typeof useQueryClient>, project: ProjectDto) {
  queryClient.setQueryData(['project', project.id], project);
  queryClient.setQueryData<ProjectDto[]>(['projects'], (current) =>
    current
      ? current.map((entry) => (entry.id === project.id ? project : entry))
      : [project],
  );
  void queryClient.invalidateQueries({ queryKey: ['overview'] });
}

export type ProjectAction = 'start' | 'stop' | 'restart' | 'deleteProcess';

const actionLabels: Record<ProjectAction, string> = {
  start: 'started',
  stop: 'stopped',
  restart: 'restarted',
  deleteProcess: 'process stopped',
};

export function useProjectLifecycleAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      projectId,
      action,
      runnerIds,
    }: {
      projectId: string;
      action: ProjectAction;
      runnerIds?: string[];
    }): Promise<{ project: ProjectDto; results?: ProjectRunnerActionItemResult[] }> => {
      switch (action) {
        case 'start':
          return (await api.projects.start(projectId, runnerIds)) as ProjectStartResult;
        case 'stop':
          return { project: await api.projects.stop(projectId, runnerIds) };
        case 'restart':
          return (await api.projects.restart(projectId, runnerIds)) as ProjectStartResult;
        case 'deleteProcess':
          return { project: await api.projects.deleteProcess(projectId, runnerIds) };
      }
    },
    onSuccess: ({ project, results }, variables) => {
      syncProjectCaches(queryClient, project);
      const failed = results?.filter((r) => r.status === 'error') ?? [];
      if (failed.length > 0) {
        toast.warning(`${project.name}: ${failed.length} runner(s) failed`, {
          description: failed.map((f) => `${f.label}: ${f.error ?? 'failed'}`).join('; '),
        });
      } else {
        toast.success(`Application ${actionLabels[variables.action]}`, {
          description: project.name,
        });
      }
    },
    onError: (error) => {
      toast.error('Action failed', { description: getErrorMessage(error) });
    },
  });
}

export function useDeployProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      projectId,
      force,
      preserveEnv,
      commitHash,
      runnerIds,
    }: {
      projectId: string;
      force?: boolean;
      preserveEnv?: boolean;
      commitHash?: string;
      runnerIds?: string[];
    }) => api.projects.deploy(projectId, { force, preserveEnv, commitHash, runnerIds }),
    onSuccess: (deployment: DeploymentDto) => {
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['project', deployment.projectId] });
      void queryClient.invalidateQueries({
        queryKey: ['project-deployments', deployment.projectId],
      });
      void queryClient.invalidateQueries({ queryKey: ['deployments'] });
      void queryClient.invalidateQueries({
        queryKey: ['project-sessions', deployment.projectId],
      });
      toast.success('Deployment succeeded', {
        description: deployment.commitMessage ?? deployment.commitHash ?? deployment.projectName,
      });
    },
    onError: (error) => {
      toast.error('Deployment failed', { description: getErrorMessage(error) });
    },
  });
}

export function useUpdateProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, input }: { projectId: string; input: ProjectUpdateInput }) =>
      api.projects.update(projectId, input),
    onSuccess: (project) => {
      syncProjectCaches(queryClient, project);
      toast.success('Configuration saved');
    },
    onError: (error) => {
      toast.error('Could not save configuration', { description: getErrorMessage(error) });
    },
  });
}

export function useCreateProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.projects.create,
    onSuccess: (project) => {
      syncProjectCaches(queryClient, project);
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      toast.success('Project registered', {
        description: `${project.name} is ready to deploy.`,
      });
    },
    onError: (error) => {
      toast.error('Could not register project', { description: getErrorMessage(error) });
    },
  });
}

export function useDeleteProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      deleteDirectory,
      confirmName,
    }: {
      projectId: string;
      deleteDirectory: boolean;
      confirmName?: string;
    }) => api.projects.remove(projectId, deleteDirectory, confirmName),
    onSuccess: (_result, variables) => {
      queryClient.removeQueries({ queryKey: ['project', variables.projectId] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      toast.success('Project removed');
    },
    onError: (error) => {
      toast.error('Could not remove project', { description: getErrorMessage(error) });
    },
  });
}

export function useReorderProjects() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => api.projects.reorder({ ids }),
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: ['projects'] });
      const previousProjects = queryClient.getQueryData<ProjectDto[]>(['projects']);
      const previousOverview = queryClient.getQueryData<OverviewResponse>(['overview']);

      queryClient.setQueryData<ProjectDto[]>(['projects'], (current) =>
        current ? orderProjects(current, ids) : current,
      );
      queryClient.setQueryData<OverviewResponse>(['overview'], (current) =>
        current ? { ...current, projects: orderProjects(current.projects, ids) } : current,
      );

      return { previousProjects, previousOverview };
    },
    onError: (error, _ids, context) => {
      if (context?.previousProjects) {
        queryClient.setQueryData(['projects'], context.previousProjects);
      }
      if (context?.previousOverview) {
        queryClient.setQueryData(['overview'], context.previousOverview);
      }
      toast.error('Could not save project order', {
        description: getErrorMessage(error),
      });
    },
    onSuccess: (projects) => {
      queryClient.setQueryData(['projects'], projects);
      queryClient.setQueryData<OverviewResponse>(['overview'], (current) =>
        current ? { ...current, projects } : current,
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
  });
}

export function useRunManualExecution() {
  return useMutation({
    mutationFn: ({ projectId, executionId }: { projectId: string; executionId: string }) =>
      api.projects.runManualExecution(projectId, executionId),
    onSuccess: (result) => {
      if (result.status === 'success') {
        toast.success(`"${result.label}" finished`, {
          description: `Completed in ${(result.durationMs / 1000).toFixed(1)}s`,
        });
      } else {
        toast.error(`"${result.label}" failed`, {
          description: result.error ?? `Exit code ${result.exitCode ?? 'unknown'}`,
        });
      }
    },
    onError: (error) => {
      toast.error('Manual execution failed', { description: getErrorMessage(error) });
    },
  });
}

export function useUpdateSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.settings.update,
    onSuccess: (settings) => {
      queryClient.setQueryData(['settings'], settings);
      toast.success('Settings saved');
    },
    onError: (error) => {
      toast.error('Could not save settings', { description: getErrorMessage(error) });
    },
  });
}
