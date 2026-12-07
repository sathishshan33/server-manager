import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { UfwDefaultsInput, UfwRuleInput, UfwStatusResponse } from '@server-manager/shared';
import { api } from '@/lib/api';

export const FIREWALL_QUERY_KEY = ['firewall', 'status'] as const;

export function useFirewallStatus() {
  return useQuery({
    queryKey: FIREWALL_QUERY_KEY,
    queryFn: () => api.firewall.status(),
    refetchInterval: 15_000,
  });
}

function useFirewallMutation<TArg = void>(
  fn: (arg: TArg) => Promise<UfwStatusResponse>,
  successMessage: string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (data) => {
      queryClient.setQueryData(FIREWALL_QUERY_KEY, data);
      toast.success(successMessage);
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Firewall operation failed');
    },
  });
}

export function useEnableFirewall() {
  return useFirewallMutation(() => api.firewall.enable(), 'UFW firewall enabled');
}

export function useDisableFirewall() {
  return useFirewallMutation(() => api.firewall.disable(), 'UFW firewall disabled');
}

export function useReloadFirewall() {
  return useFirewallMutation(() => api.firewall.reload(), 'UFW rules reloaded');
}

export function useResetFirewall() {
  return useFirewallMutation(() => api.firewall.reset(), 'UFW rules reset to defaults');
}

export function useUpdateFirewallDefaults() {
  return useFirewallMutation(
    (payload: UfwDefaultsInput) => api.firewall.updateDefaults(payload),
    'Default policies updated',
  );
}

export function useAddFirewallRule() {
  return useFirewallMutation(
    (payload: UfwRuleInput) => api.firewall.addRule(payload),
    'Firewall rule added',
  );
}

export function useDeleteFirewallRule() {
  return useFirewallMutation(
    (number: number) => api.firewall.deleteRule(number),
    'Firewall rule deleted',
  );
}
