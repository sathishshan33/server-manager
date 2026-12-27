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
        current ? [...current, group] : [group],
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
        current ? current.map((g) => (g.id === group.id ? group : g)) : [group],
      );
      toast.success(`Group "${group.name}" updated`);
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Failed to update group');
    },
  });
}

function orderGroups(groups: ProjectGroupDto[], ids: string[]): ProjectGroupDto[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const ordered: ProjectGroupDto[] = [];
  for (const id of ids) {
    const group = byId.get(id);
    if (group) ordered.push(group);
  }
  const known = new Set(ids);
  for (const group of groups) {
    if (!known.has(group.id)) ordered.push(group);
  }
  return ordered;
}

export function useReorderProjectGroups() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => api.groups.reorderList(ids),
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: GROUPS_QUERY_KEY });
      const previousGroups = queryClient.getQueryData<ProjectGroupDto[]>(GROUPS_QUERY_KEY);
      queryClient.setQueryData<ProjectGroupDto[]>(GROUPS_QUERY_KEY, (current) =>
        current ? orderGroups(current, ids) : current,
      );
      return { previousGroups };
    },
    onError: (err: unknown, _ids, context) => {
      if (context?.previousGroups) {
        queryClient.setQueryData(GROUPS_QUERY_KEY, context.previousGroups);
      }
      toast.error(err instanceof Error ? err.message : 'Could not save group order');
    },
    onSuccess: (groups) => {
      queryClient.setQueryData(GROUPS_QUERY_KEY, groups);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: GROUPS_QUERY_KEY });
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
      runnerSelections,
    }: {
      id: string;
      action: 'start' | 'stop' | 'restart';
      runnerSelections?: Record<string, string[]>;
    }) => {
      if (action === 'start') return api.groups.start(id, runnerSelections);
      if (action === 'stop') return api.groups.stop(id);
      return api.groups.restart(id, runnerSelections);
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
