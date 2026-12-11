import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ProjectGroupDto, ProjectGroupInput } from '@server-manager/shared';
import { api } from '@/lib/api';

export const GROUPS_QUERY_KEY = ['groups'] as const;

export function useProjectGroups() {
  return useQuery({
    queryKey: GROUPS_QUERY_KEY,
    queryFn: () => api.groups.list(),
  });
}

export function useCreateProjectGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: ProjectGroupInput) => api.groups.create(payload),
    onSuccess: (group) => {
      queryClient.setQueryData<ProjectGroupDto[]>(GROUPS_QUERY_KEY, (current) =>
        current ? [...current, group].sort((a, b) => a.name.localeCompare(b.name)) : [group],
      );
      toast.success(`Group "${group.name}" created`);
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Failed to create group');
    },
  });
}

export function useUpdateProjectGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Partial<ProjectGroupInput> }) =>
      api.groups.update(id, payload),
    onSuccess: (group) => {
      queryClient.setQueryData<ProjectGroupDto[]>(GROUPS_QUERY_KEY, (current) =>
        current
          ? current
              .map((g) => (g.id === group.id ? group : g))
              .sort((a, b) => a.name.localeCompare(b.name))
          : [group],
      );
      toast.success(`Group "${group.name}" updated`);
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Failed to update group');
    },
  });
}

export function useDeleteProjectGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.groups.delete(id),
    onSuccess: (_res, id) => {
      queryClient.setQueryData<ProjectGroupDto[]>(GROUPS_QUERY_KEY, (current) =>
        current ? current.filter((g) => g.id !== id) : [],
      );
      toast.success('Group deleted');
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Failed to delete group');
    },
  });
}

export function useReorderProjectGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, projectIds }: { id: string; projectIds: string[] }) =>
      api.groups.reorder(id, projectIds),
    onSuccess: (group) => {
      queryClient.setQueryData<ProjectGroupDto[]>(GROUPS_QUERY_KEY, (current) =>
        current ? current.map((g) => (g.id === group.id ? group : g)) : [group],
      );
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Failed to reorder group');
    },
  });
}

export function useGroupLifecycleAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      action,
    }: {
      id: string;
      action: 'start' | 'stop' | 'restart';
    }) => {
      if (action === 'start') return api.groups.start(id);
      if (action === 'stop') return api.groups.stop(id);
      return api.groups.restart(id);
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
      const failed = res.results.filter((r) => r.status === 'error');
      if (failed.length > 0) {
        toast.warning(`${res.groupName}: ${res.action} finished with ${failed.length} error(s)`, {
          description: failed.map((f) => `${f.projectName}: ${f.error ?? 'failed'}`).join('; '),
        });
      } else {
        toast.success(`Group "${res.groupName}" ${res.action}ed (${res.results.length} projects)`);
      }
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Group action failed');
    },
  });
}
