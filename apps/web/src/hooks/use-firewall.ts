import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { UfwDefaultsInput, UfwRuleInput, UfwStatusResponse } from '@server-manager/shared';
import { ApiError, api, setFirewallToken } from '@/lib/api';

export const FIREWALL_QUERY_KEY = ['firewall', 'status'] as const;
export const FIREWALL_2FA_QUERY_KEY = ['firewall', '2fa'] as const;

export function useFirewallTwoFactorStatus() {
  return useQuery({
    queryKey: FIREWALL_2FA_QUERY_KEY,
    queryFn: () => api.firewall.twoFactor.status(),
    refetchInterval: 15_000,
  });
}

export function useSendFirewallCode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.firewall.twoFactor.send(),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: FIREWALL_2FA_QUERY_KEY });
      toast.success(`6-digit code sent to ${res.maskedEmail}`);
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Failed to send verification code');
    },
  });
}

export function useVerifyFirewallCode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => api.firewall.twoFactor.verify(code),
    onSuccess: (res) => {
      setFirewallToken(res.token);
      void queryClient.invalidateQueries({ queryKey: FIREWALL_2FA_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: FIREWALL_QUERY_KEY });
      toast.success('Firewall access unlocked');
    },
    onError: (err: unknown) => {
      toast.error(err instanceof Error ? err.message : 'Verification failed');
    },
  });
}

export function useLockFirewall() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.firewall.twoFactor.lock(),
    onSuccess: () => {
      setFirewallToken(null);
      queryClient.removeQueries({ queryKey: FIREWALL_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: FIREWALL_2FA_QUERY_KEY });
      toast.success('Firewall locked');
    },
  });
}

export function useFirewallStatus(enabled = true) {
  return useQuery({
    queryKey: FIREWALL_QUERY_KEY,
    queryFn: () => api.firewall.status(),
    enabled,
    refetchInterval: enabled ? 15_000 : false,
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
      if (err instanceof ApiError && err.status === 401) {
        setFirewallToken(null);
        void queryClient.invalidateQueries({ queryKey: FIREWALL_2FA_QUERY_KEY });
      }
      toast.error(err instanceof Error ? err.message : 'Firewall operation failed');
    },
  });
}

export function useEnableFirewall() {
  return useFirewallMutation(() => api.firewall.enable(), 'UFW firewall enabled');
}

export function useReloadFirewall() {
  return useFirewallMutation(() => api.firewall.reload(), 'UFW rules reloaded');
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
