import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  FirewallDiscoveryResponse,
  IptablesDeleteInput,
  IptablesMoveInput,
  IptablesPolicyInput,
  IptablesReplaceInput,
  IptablesRuleInput,
  NftDeleteInput,
  NftRuleInput,
  UfwDefaultsInput,
  UfwRuleInput,
} from '@server-manager/shared';
import { ApiError, api, setFirewallToken } from '@/lib/api';

export const FIREWALL_DISCOVERY_KEY = ['firewall', 'discover'] as const;
export const FIREWALL_AUDIT_KEY = ['firewall', 'audit'] as const;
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
      void queryClient.invalidateQueries({ queryKey: FIREWALL_DISCOVERY_KEY });
      void queryClient.invalidateQueries({ queryKey: FIREWALL_AUDIT_KEY });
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
      queryClient.removeQueries({ queryKey: FIREWALL_DISCOVERY_KEY });
      queryClient.removeQueries({ queryKey: FIREWALL_AUDIT_KEY });
      void queryClient.invalidateQueries({ queryKey: FIREWALL_2FA_QUERY_KEY });
      toast.success('Firewall locked');
    },
  });
}

export function useFirewallDiscovery(enabled = true) {
  return useQuery({
    queryKey: FIREWALL_DISCOVERY_KEY,
    queryFn: () => api.firewall.discover(),
    enabled,
    refetchInterval: enabled ? 15_000 : false,
  });
}

export function useFirewallAudit(enabled = true) {
  return useQuery({
    queryKey: FIREWALL_AUDIT_KEY,
    queryFn: () => api.firewall.audit.list(),
    enabled,
  });
}

function useDiscoveryMutation<TArg = void>(
  fn: (arg: TArg) => Promise<FirewallDiscoveryResponse>,
  successMessage: string,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (data) => {
      queryClient.setQueryData(FIREWALL_DISCOVERY_KEY, data);
      void queryClient.invalidateQueries({ queryKey: FIREWALL_AUDIT_KEY });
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
  return useDiscoveryMutation(() => api.firewall.enable(), 'UFW firewall enabled');
}

export function useReloadFirewall() {
  return useDiscoveryMutation(() => api.firewall.reload(), 'UFW rules reloaded');
}

export function useUpdateFirewallDefaults() {
  return useDiscoveryMutation(
    (payload: UfwDefaultsInput) => api.firewall.updateDefaults(payload),
    'UFW default policies updated',
  );
}

export function useAddFirewallRule() {
  return useDiscoveryMutation(
    (payload: UfwRuleInput) => api.firewall.addRule(payload),
    'UFW rule added',
  );
}

export function useDeleteFirewallRule() {
  return useDiscoveryMutation(
    (number: number) => api.firewall.deleteRule(number),
    'UFW rule deleted',
  );
}

export function useAddIptablesRule() {
  return useDiscoveryMutation(
    (payload: IptablesRuleInput) => api.firewall.iptables.addRule(payload),
    'iptables rule added',
  );
}

export function useReplaceIptablesRule() {
  return useDiscoveryMutation(
    (payload: IptablesReplaceInput) => api.firewall.iptables.replaceRule(payload),
    'iptables rule updated',
  );
}

export function useDeleteIptablesRule() {
  return useDiscoveryMutation(
    (payload: IptablesDeleteInput) => api.firewall.iptables.deleteRule(payload),
    'iptables rule deleted',
  );
}

export function useMoveIptablesRule() {
  return useDiscoveryMutation(
    (payload: IptablesMoveInput) => api.firewall.iptables.moveRule(payload),
    'Rule order updated',
  );
}

export function useSetIptablesPolicy() {
  return useDiscoveryMutation(
    (payload: IptablesPolicyInput) => api.firewall.iptables.setPolicy(payload),
    'Chain policy updated',
  );
}

export function useAddNftRule() {
  return useDiscoveryMutation(
    (payload: NftRuleInput) => api.firewall.nft.addRule(payload),
    'nftables rule added',
  );
}

export function useDeleteNftRule() {
  return useDiscoveryMutation(
    (payload: NftDeleteInput) => api.firewall.nft.deleteRule(payload),
    'nftables rule deleted',
  );
}

export function useRestoreFirewallSnapshot() {
  return useDiscoveryMutation(
    (id: string) => api.firewall.audit.restore(id),
    'Previous firewall snapshot restored',
  );
}
