import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

export function useOverview() {
  return useQuery({
    queryKey: ['overview'],
    queryFn: api.overview,
    staleTime: 8_000,
  });
}

export function useProjects() {
  return useQuery({
    queryKey: ['projects'],
    queryFn: api.projects.list,
    staleTime: 5_000,
  });
}

export function useSystemdUnits(enabled = true) {
  return useQuery({
    queryKey: ['systemd-units'],
    queryFn: api.projects.systemdUnits,
    enabled,
    staleTime: 30_000,
  });
}

export function useProject(id: string | undefined) {
  return useQuery({
    queryKey: ['project', id],
    queryFn: () => api.projects.get(id as string),
    enabled: Boolean(id),
    staleTime: 5_000,
  });
}

export function useProjectDeployments(id: string | undefined) {
  return useQuery({
    queryKey: ['project-deployments', id],
    queryFn: () => api.projects.deployments(id as string),
    enabled: Boolean(id),
    refetchInterval: 10_000,
  });
}

export function useProjectReadme(id: string | undefined) {
  return useQuery({
    queryKey: ['project-readme', id],
    queryFn: () => api.projects.readme(id as string),
    enabled: Boolean(id),
    staleTime: 15_000,
  });
}

export function useAllDeployments() {
  return useQuery({
    queryKey: ['deployments'],
    queryFn: api.deployments.list,
    refetchInterval: 10_000,
  });
}

export function useProjectMetrics(id: string | undefined, hours = 6) {
  return useQuery({
    queryKey: ['project-metrics', id, hours],
    queryFn: () => api.projects.metrics(id as string, hours),
    enabled: Boolean(id),
    refetchInterval: 15_000,
  });
}

export function useProjectSessions(id: string | undefined) {
  return useQuery({
    queryKey: ['project-sessions', id],
    queryFn: () => api.projects.sessions(id as string),
    enabled: Boolean(id),
    refetchInterval: 15_000,
  });
}

export function useGitStatus(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['project-git', id],
    queryFn: () => api.projects.gitStatus(id as string),
    enabled: Boolean(id) && enabled,
    refetchInterval: 20_000,
  });
}

export function useGitBranches(id: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['project-branches', id],
    queryFn: () => api.projects.gitBranches(id as string),
    enabled: Boolean(id) && enabled,
    staleTime: 60_000,
  });
}

export function useManagerSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: api.settings.get });
}

export function useActiveTasks() {
  return useQuery({
    queryKey: ['active-tasks'],
    queryFn: api.tasks,
    staleTime: 3_000,
  });
}
