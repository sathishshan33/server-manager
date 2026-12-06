import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { UptimeSettingsDto } from '@server-manager/shared';
import { api } from '@/lib/api';

export interface UptimeRange {
  from: string;
  to: string;
}

export function useUptimeStatus() {
  return useQuery({
    queryKey: ['uptime', 'status'],
    queryFn: api.uptime.status,
    refetchInterval: 20_000,
  });
}

export function useUptimeStats(range: UptimeRange) {
  return useQuery({
    queryKey: ['uptime', 'stats', range.from, range.to],
    queryFn: () => api.uptime.stats(range.from, range.to),
    refetchInterval: 60_000,
  });
}

export function useUptimeTimeline(range: UptimeRange) {
  return useQuery({
    queryKey: ['uptime', 'timeline', range.from, range.to],
    queryFn: () => api.uptime.timeline(range.from, range.to),
    refetchInterval: 60_000,
  });
}

export function useUptimeHistory(range: UptimeRange, page: number, enabled = true) {
  return useQuery({
    queryKey: ['uptime', 'history', range.from, range.to, page],
    queryFn: () => api.uptime.history(range.from, range.to, page),
    enabled,
    refetchInterval: enabled ? 60_000 : false,
  });
}

export function useUpdateUptimeSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<UptimeSettingsDto>) => api.uptime.updateSettings(patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['uptime'] });
      toast.success('Uptime settings saved');
    },
    onError: (error) => {
      toast.error('Could not save uptime settings', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    },
  });
}

export function useRunUptimeCheck() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.uptime.checkNow,
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['uptime'] });
      toast.success(
        result.check.network === 'ok'
          ? `Check OK in ${result.check.responseTimeMs ?? 0}ms`
          : result.check.network === 'down'
            ? 'Uptime check recorded a network failure'
            : 'Uptime check recorded; endpoint is not configured',
      );
    },
    onError: (error) => {
      toast.error('Uptime check failed', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    },
  });
}

export function useRunMaintenance() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.settings.runMaintenance,
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['uptime'] });
      toast.success('Maintenance complete', {
        description: `${result.archived} uptime rows archived · ${result.deleted} backup files removed`,
      });
    },
    onError: (error) => {
      toast.error('Maintenance failed', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    },
  });
}
