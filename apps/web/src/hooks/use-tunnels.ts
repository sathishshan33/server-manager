import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { CloudflareIngressInput, CloudflareTunnelStatusResponse } from '@server-manager/shared';
import { api } from '@/lib/api';

export const TUNNEL_QUERY_KEY = ['tunnels', 'status'] as const;

export function useTunnelStatus() {
  return useQuery({
    queryKey: TUNNEL_QUERY_KEY,
    queryFn: () => api.tunnels.status(),
    refetchInterval: 30_000,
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

export function useAddTunnelRule() {
  return useTunnelMutation(
    (payload: CloudflareIngressInput) => api.tunnels.addRule(payload),
    'Tunnel endpoint added',
  );
}

export function useUpdateTunnelRule() {
  return useTunnelMutation(
    ({ index, payload }: { index: number; payload: CloudflareIngressInput }) =>
      api.tunnels.updateRule(index, payload),
    'Tunnel endpoint updated',
  );
}

export function useDeleteTunnelRule() {
  return useTunnelMutation(
    ({ index, deleteDns }: { index: number; deleteDns?: boolean }) =>
      api.tunnels.deleteRule(index, deleteDns),
    'Tunnel endpoint removed',
  );
}
