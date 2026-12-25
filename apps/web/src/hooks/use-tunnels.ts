import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { CloudflareIngressInput, CloudflareTunnelStatusResponse } from '@server-manager/shared';
import { api } from '@/lib/api';

export const TUNNEL_QUERY_KEY = ['tunnels', 'status'] as const;

export function useTunnelStatus() {
  return useQuery({
    queryKey: TUNNEL_QUERY_KEY,
    queryFn: () => api.tunnels.status(),
  });
}

function useTunnelMutation<TArg>(
  fn: (arg: TArg) => Promise<CloudflareTunnelStatusResponse>,
  successMessage: string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (data) => {
      queryClient.setQueryData(TUNNEL_QUERY_KEY, data);
      toast.success(successMessage);
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Cloudflare Tunnel operation failed');
    },
  });
}

export function useSyncTunnelRules() {
  return useTunnelMutation(
    () => api.tunnels.sync(),
    'Synced routes from Cloudflare',
  );
}

export function useAddTunnelRule() {
  return useTunnelMutation(
    (payload: CloudflareIngressInput) => api.tunnels.addRule(payload),
    'Tunnel endpoint added and synced to Cloudflare',
  );
}

export function useUpdateTunnelRule() {
  return useTunnelMutation(
    ({ id, payload }: { id: string; payload: CloudflareIngressInput }) =>
      api.tunnels.updateRule(id, payload),
    'Tunnel endpoint updated and synced to Cloudflare',
  );
}

export function useDeleteTunnelRule() {
  return useTunnelMutation(
    ({ id, deleteDns }: { id: string; deleteDns?: boolean }) =>
      api.tunnels.deleteRule(id, deleteDns),
    'Tunnel endpoint removed and synced to Cloudflare',
  );
}
