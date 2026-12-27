import * as React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Container,
  History,
  Info,
  KeyRound,
  Layers,
  Lock,
  Mail,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import {
  IPTABLES_TABLES,
  UFW_DIRECTIONS,
  UFW_LOGGING_LEVELS,
  UFW_POLICIES,
  UFW_PROTOCOLS,
  UFW_RULE_ACTIONS,
  type FirewallRuleOrigin,
  type IptablesTable,
  type UfwDirection,
  type UfwLoggingLevel,
  type UfwPolicy,
  type UfwProtocol,
  type UfwRuleAction,
  type UnifiedFirewallRule,
} from '@server-manager/shared';
import { IptablesRuleDialog } from '@/components/firewall/iptables-rule-dialog';
import { NetworkFlowView } from '@/components/firewall/network-flow-view';
import { RuleExplainerDialog } from '@/components/firewall/rule-explainer-dialog';
import { PageHeader } from '@/components/layout/page-header';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  useAddFirewallRule,
  useAddIptablesRule,
  useAddNftRule,
  useDeleteFirewallRule,
  useDeleteIptablesRule,
  useDeleteNftRule,
  useEnableFirewall,
  useFirewallAudit,
  useFirewallDiscovery,
  useFirewallTwoFactorStatus,
  useLockFirewall,
  useMoveIptablesRule,
  useReloadFirewall,
  useReplaceIptablesRule,
  useRestoreFirewallSnapshot,
  useSendFirewallCode,
  useSetIptablesPolicy,
  useUpdateFirewallDefaults,
  useVerifyFirewallCode,
} from '@/hooks/use-firewall';
import { cn, formatBytes, relativeTime } from '@/lib/utils';

function actionBadgeTone(action: string): string {
  const upper = action.toUpperCase();
  if (upper.startsWith('ALLOW') || upper === 'ACCEPT' || upper === 'RETURN') {
    return 'border-success/30 bg-success/10 text-success';
  }
  if (upper.startsWith('LIMIT') || upper === 'LOG') {
    return 'border-warning/30 bg-warning/10 text-warning';
  }
  if (upper.startsWith('DROP') || upper.startsWith('REJECT') || upper.startsWith('DENY')) {
    return 'border-danger/30 bg-danger/10 text-danger';
  }
  return 'border-line bg-white/[0.04] text-muted';
}

function originBadgeTone(origin: FirewallRuleOrigin): string {
  if (origin === 'docker') return 'border-info/30 bg-info/10 text-info';
  if (origin === 'ufw') return 'border-accent/30 bg-accent/10 text-accent';
  if (origin === 'server-manager') return 'border-success/30 bg-success/10 text-success';
  if (origin === 'system') return 'border-warning/30 bg-warning/10 text-warning';
  return 'border-line bg-white/[0.04] text-subtle';
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function FirewallPage() {
  const twoFactorQuery = useFirewallTwoFactorStatus();
  const sendCodeMutation = useSendFirewallCode();
  const verifyCodeMutation = useVerifyFirewallCode();
  const lockMutation = useLockFirewall();

  const twoFactor = twoFactorQuery.data;
  const unlocked = Boolean(twoFactor?.unlocked);

  const [otpCode, setOtpCode] = React.useState('');
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  React.useEffect(() => {
    if (unlocked) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [unlocked]);

  const challengeExpiresMs = twoFactor?.challengeExpiresAt
    ? new Date(twoFactor.challengeExpiresAt).getTime()
    : 0;
  const resendAvailableMs = twoFactor?.resendAvailableAt
    ? new Date(twoFactor.resendAvailableAt).getTime()
    : 0;
  const challengeRemainingMs = Math.max(0, challengeExpiresMs - nowMs);
  const resendRemainingMs = Math.max(0, resendAvailableMs - nowMs);
  const hasActiveChallenge = Boolean(twoFactor?.challengePending && challengeRemainingMs > 0);
  const challengeExpired = Boolean(twoFactor?.challengeExpiresAt && challengeRemainingMs === 0);

  const discoveryQuery = useFirewallDiscovery(unlocked);
  const auditQuery = useFirewallAudit(unlocked);

  const enableMutation = useEnableFirewall();
  const reloadMutation = useReloadFirewall();
  const defaultsMutation = useUpdateFirewallDefaults();
  const addUfwRuleMutation = useAddFirewallRule();
  const deleteUfwRuleMutation = useDeleteFirewallRule();

  const addIptablesMutation = useAddIptablesRule();
  const replaceIptablesMutation = useReplaceIptablesRule();
  const deleteIptablesMutation = useDeleteIptablesRule();
  const moveIptablesMutation = useMoveIptablesRule();
  const setPolicyMutation = useSetIptablesPolicy();

  const addNftMutation = useAddNftRule();
  const deleteNftMutation = useDeleteNftRule();
  const restoreSnapshotMutation = useRestoreFirewallSnapshot();

  const discovery = discoveryQuery.data;
  const connected = discovery?.bridgeConnected ?? false;
  const ufwData = discovery?.ufw;
  const caps = discovery?.capabilities;
  const allRules = discovery?.rules ?? [];
  const allChains = discovery?.chains ?? [];

  const [activeTab, setActiveTab] = React.useState('overview');
  const [explainingRule, setExplainingRule] = React.useState<UnifiedFirewallRule | null>(null);

  // All Rules filters
  const [allSearch, setAllSearch] = React.useState('');
  const [backendFilter, setBackendFilter] = React.useState<string>('all');
  const [originFilter, setOriginFilter] = React.useState<string>('all');
  const [actionFilter, setActionFilter] = React.useState<string>('all');

  // UFW defaults & add rule form
  const [incoming, setIncoming] = React.useState<UfwPolicy>('deny');
  const [outgoing, setOutgoing] = React.useState<UfwPolicy>('allow');
  const [routed, setRouted] = React.useState<UfwPolicy>('deny');
  const [logging, setLogging] = React.useState<UfwLoggingLevel>('low');

  React.useEffect(() => {
    if (!ufwData) return;
    if (ufwData.defaultIncoming) setIncoming(ufwData.defaultIncoming);
    if (ufwData.defaultOutgoing) setOutgoing(ufwData.defaultOutgoing);
    if (ufwData.defaultRouted) setRouted(ufwData.defaultRouted);
    if (ufwData.logging) setLogging(ufwData.logging);
  }, [ufwData]);

  const [ruleAction, setRuleAction] = React.useState<UfwRuleAction>('allow');
  const [direction, setDirection] = React.useState<UfwDirection>('in');
  const [ruleMode, setRuleMode] = React.useState<'port' | 'app'>('port');
  const [protocol, setProtocol] = React.useState<UfwProtocol>('tcp');
  const [port, setPort] = React.useState('');
  const [appProfile, setAppProfile] = React.useState('');
  const [fromIp, setFromIp] = React.useState('');
  const [toIp, setToIp] = React.useState('');
  const [interfaceName, setInterfaceName] = React.useState('');
  const [insertAt, setInsertAt] = React.useState('');
  const [comment, setComment] = React.useState('');
  const [ufwSearch, setUfwSearch] = React.useState('');
  const [ipFilter, setIpFilter] = React.useState<'all' | 'v4' | 'v6'>('all');

  // iptables tab state
  const [iptFamily, setIptFamily] = React.useState<'ipv4' | 'ipv6'>('ipv4');
  const [iptTable, setIptTable] = React.useState<IptablesTable>('filter');
  const [iptChainFilter, setIptChainFilter] = React.useState<string>('all');
  const [iptDialogOpen, setIptDialogOpen] = React.useState(false);
  const [iptEditingRule, setIptEditingRule] = React.useState<UnifiedFirewallRule | null>(null);
  const [iptDefaultChain, setIptDefaultChain] = React.useState('DOCKER-USER');
  const [iptDeleteTarget, setIptDeleteTarget] = React.useState<UnifiedFirewallRule | null>(null);
  const [policyTarget, setPolicyTarget] = React.useState<{
    chain: 'INPUT' | 'FORWARD' | 'OUTPUT' | 'PREROUTING' | 'POSTROUTING';
    policy: 'ACCEPT' | 'DROP';
  } | null>(null);

  // nftables add rule state
  const [nftFamily, setNftFamily] = React.useState<'ip' | 'ip6' | 'inet'>('inet');
  const [nftTable, setNftTable] = React.useState('');
  const [nftChain, setNftChain] = React.useState('');
  const [nftAction, setNftAction] = React.useState<'accept' | 'drop' | 'reject' | 'return'>('accept');
  const [nftProto, setNftProto] = React.useState<'tcp' | 'udp'>('tcp');
  const [nftDport, setNftDport] = React.useState('');
  const [nftSrc, setNftSrc] = React.useState('');
  const nftComment = 'server-manager';

  // Confirmations
  const [confirmEnableOpen, setConfirmEnableOpen] = React.useState(false);
  const [ufwDeleteTarget, setUfwDeleteTarget] = React.useState<number | null>(null);
  const [restoreTargetId, setRestoreTargetId] = React.useState<string | null>(null);

  const anyMutating =
    enableMutation.isPending ||
    reloadMutation.isPending ||
    defaultsMutation.isPending ||
    addUfwRuleMutation.isPending ||
    deleteUfwRuleMutation.isPending ||
    addIptablesMutation.isPending ||
    replaceIptablesMutation.isPending ||
    deleteIptablesMutation.isPending ||
    moveIptablesMutation.isPending ||
    setPolicyMutation.isPending ||
    addNftMutation.isPending ||
    deleteNftMutation.isPending ||
    restoreSnapshotMutation.isPending;

  const hasSshAllowRule = React.useMemo(
    () =>
      (ufwData?.rules ?? []).some(
        (r) =>
          r.action === 'ALLOW' &&
          r.direction === 'in' &&
          (/\b22\b/.test(r.to) || /ssh/i.test(r.to)),
      ),
    [ufwData?.rules],
  );

  const filteredAllRules = React.useMemo(() => {
    const q = allSearch.trim().toLowerCase();
    return allRules.filter((r) => {
      if (backendFilter !== 'all' && r.backend !== backendFilter) return false;
      if (originFilter !== 'all' && r.origin !== originFilter) return false;
      if (actionFilter !== 'all' && !r.action.toUpperCase().includes(actionFilter)) return false;
      if (!q) return true;
      return (
        r.chain.toLowerCase().includes(q) ||
        r.table.toLowerCase().includes(q) ||
        r.source.toLowerCase().includes(q) ||
        r.destination.toLowerCase().includes(q) ||
        (r.destinationPort ?? '').toLowerCase().includes(q) ||
        (r.inInterface ?? '').toLowerCase().includes(q) ||
        (r.comment ?? '').toLowerCase().includes(q) ||
        r.explanation.summary.toLowerCase().includes(q)
      );
    });
  }, [allRules, allSearch, backendFilter, originFilter, actionFilter]);

  const filteredUfwRules = React.useMemo(() => {
    const q = ufwSearch.trim().toLowerCase();
    return (ufwData?.rules ?? []).filter((rule) => {
      if (ipFilter === 'v4' && rule.ipv6) return false;
      if (ipFilter === 'v6' && !rule.ipv6) return false;
      if (!q) return true;
      return (
        rule.to.toLowerCase().includes(q) ||
        rule.from.toLowerCase().includes(q) ||
        rule.action.toLowerCase().includes(q) ||
        (rule.comment ?? '').toLowerCase().includes(q)
      );
    });
  }, [ufwData?.rules, ipFilter, ufwSearch]);

  const iptBackend = iptFamily === 'ipv6' ? 'ip6tables' : 'iptables';
  const iptChainsForTable = React.useMemo(
    () =>
      allChains.filter(
        (c) => c.backend === iptBackend && c.table === iptTable,
      ),
    [allChains, iptBackend, iptTable],
  );
  const iptRulesForTable = React.useMemo(
    () =>
      allRules.filter(
        (r) =>
          r.backend === iptBackend &&
          r.table === iptTable &&
          (iptChainFilter === 'all' || r.chain === iptChainFilter),
      ),
    [allRules, iptBackend, iptTable, iptChainFilter],
  );

  const nftChains = React.useMemo(
    () => allChains.filter((c) => c.backend === 'nftables'),
    [allChains],
  );
  const nftRules = React.useMemo(
    () => allRules.filter((r) => r.backend === 'nftables'),
    [allRules],
  );

  const dockerUserRules = React.useMemo(
    () =>
      allRules.filter(
        (r) =>
          (r.backend === 'iptables' || r.backend === 'ip6tables') &&
          r.chain === 'DOCKER-USER',
      ),
    [allRules],
  );
  const dockerManagedRules = React.useMemo(
    () =>
      allRules.filter(
        (r) =>
          (r.backend === 'iptables' || r.backend === 'ip6tables') &&
          r.chain.startsWith('DOCKER') &&
          r.chain !== 'DOCKER-USER',
      ),
    [allRules],
  );

  const handleAddUfwRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedInsert = insertAt.trim() ? Number(insertAt.trim()) : undefined;
    await addUfwRuleMutation.mutateAsync({
      action: ruleAction,
      direction,
      protocol: ruleMode === 'app' ? 'any' : protocol,
      port: ruleMode === 'port' && port.trim() ? port.trim() : undefined,
      appProfile: ruleMode === 'app' && appProfile.trim() ? appProfile.trim() : undefined,
      from: fromIp.trim() || undefined,
      to: toIp.trim() || undefined,
      interfaceName: interfaceName.trim() || undefined,
      insertAt: parsedInsert,
      comment: comment.trim() || undefined,
    });
    setPort('');
    setFromIp('');
    setToIp('');
    setInterfaceName('');
    setInsertAt('');
    setComment('');
  };

  const renderIptablesRuleRow = (rule: UnifiedFirewallRule, chainTotal: number) => {
    const family = rule.family === 'ipv6' ? 'ipv6' : 'ipv4';
    const table = (IPTABLES_TABLES.includes(rule.table as IptablesTable)
      ? rule.table
      : 'filter') as IptablesTable;
    return (
      <tr
        key={rule.id}
        className="cursor-pointer hover:bg-white/[0.03]"
        onClick={() => setExplainingRule(rule)}
      >
        <td className="py-2.5 pr-3 font-mono text-subtle">#{rule.position}</td>
        <td className="py-2.5 pr-3 font-mono text-muted">{rule.chain}</td>
        <td className="py-2.5 pr-3">
          <Badge className={actionBadgeTone(rule.action)}>{rule.action}</Badge>
        </td>
        <td className="py-2.5 pr-3 font-mono text-muted">{rule.protocol}</td>
        <td className="py-2.5 pr-3 font-mono text-ink">{rule.source}</td>
        <td className="py-2.5 pr-3 font-mono text-ink">{rule.destination}</td>
        <td className="py-2.5 pr-3 font-mono text-muted">
          {rule.destinationPort ?? rule.sourcePort ?? '-'}
        </td>
        <td className="py-2.5 pr-3 font-mono text-subtle">
          {rule.inInterface ?? rule.outInterface ?? '*'}
        </td>
        <td className="py-2.5 pr-3 font-mono text-[11px] text-subtle">
          {rule.packets !== null ? `${rule.packets.toLocaleString()}` : '-'}
        </td>
        <td className="py-2.5 pr-3">
          <Badge className={originBadgeTone(rule.origin)}>{rule.originLabel}</Badge>
        </td>
        <td
          className="py-2.5 text-right"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="inline-flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-subtle hover:text-ink"
              disabled={anyMutating || rule.position <= 1}
              title="Move up"
              onClick={() =>
                moveIptablesMutation.mutate({
                  family,
                  table,
                  chain: rule.chain,
                  fromPosition: rule.position,
                  toPosition: rule.position - 1,
                })
              }
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-subtle hover:text-ink"
              disabled={anyMutating || rule.position >= chainTotal}
              title="Move down"
              onClick={() =>
                moveIptablesMutation.mutate({
                  family,
                  table,
                  chain: rule.chain,
                  fromPosition: rule.position,
                  toPosition: rule.position + 1,
                })
              }
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-subtle hover:text-ink"
              disabled={anyMutating}
              title="Edit rule"
              onClick={() => {
                setIptEditingRule(rule);
                setIptDialogOpen(true);
              }}
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-subtle hover:text-danger"
              disabled={anyMutating}
              title="Delete rule"
              onClick={() => setIptDeleteTarget(rule)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </td>
      </tr>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Security & Netfilter"
        title="Linux Firewall Control"
        description="Complete visibility and safe management across UFW, iptables, nftables, and Docker chains."
        actions={
          unlocked ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void discoveryQuery.refetch();
                  void auditQuery.refetch();
                }}
                disabled={discoveryQuery.isFetching}
              >
                <RefreshCw
                  className={cn('mr-1.5 h-3.5 w-3.5', discoveryQuery.isFetching && 'animate-spin')}
                />
                Refresh
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => lockMutation.mutate()}
                disabled={lockMutation.isPending}
              >
                <Lock className="mr-1.5 h-3.5 w-3.5" />
                Lock
              </Button>
            </div>
          ) : null
        }
      />

      {!unlocked ? (
        <Card className="mx-auto max-w-lg">
          <CardHeader className="border-b border-line/70 pb-3.5">
            <CardTitle className="flex items-center gap-2 text-sm">
              <KeyRound className="h-4 w-4 text-accent" />
              Email Two-Factor Authentication Required
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 p-5 text-xs">
            {twoFactorQuery.isLoading ? (
              <div className="text-subtle">Checking Firewall 2FA status...</div>
            ) : !twoFactor?.configuredEmail ? (
              <div className="space-y-2 rounded-md border border-warning/30 bg-warning/[0.04] p-3 text-muted">
                <div className="font-medium text-warning">2FA email not configured</div>
                <p>
                  Set <code className="text-ink">SERVER_MANAGER_FIREWALL_2FA_EMAIL</code> in{' '}
                  <code className="text-ink">.env</code> and restart{' '}
                  <code className="text-ink">server-manager</code> to enable Firewall access.
                </p>
              </div>
            ) : !twoFactor.smtpConfigured ? (
              <div className="space-y-2 rounded-md border border-warning/30 bg-warning/[0.04] p-3 text-muted">
                <div className="font-medium text-warning">SMTP not configured</div>
                <p>
                  Set <code className="text-ink">SERVER_MANAGER_SMTP_HOST</code> (and credentials)
                  in <code className="text-ink">.env</code> and restart{' '}
                  <code className="text-ink">server-manager</code> so 6-digit codes can be sent to{' '}
                  <span className="font-mono text-ink">{twoFactor.configuredEmail}</span>.
                </p>
              </div>
            ) : (
              <>
                <p className="text-muted">
                  Send a 6-digit verification code to{' '}
                  <span className="font-mono text-ink">{twoFactor.configuredEmail}</span>. You have
                  2 minutes to verify before the code expires.
                </p>

                {!hasActiveChallenge && !challengeExpired ? (
                  <Button
                    onClick={() => {
                      setOtpCode('');
                      sendCodeMutation.mutate();
                    }}
                    disabled={sendCodeMutation.isPending}
                    className="w-full"
                  >
                    <Mail className="mr-1.5 h-3.5 w-3.5" />
                    {sendCodeMutation.isPending ? 'Sending code...' : 'Send 6-digit code'}
                  </Button>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (/^\d{6}$/.test(otpCode.trim())) {
                        verifyCodeMutation.mutate(otpCode.trim());
                      }
                    }}
                    className="space-y-3"
                  >
                    <div className="flex items-center justify-between rounded-md border border-line bg-[#0a0c0f] px-3 py-2">
                      <span className="text-subtle">
                        {hasActiveChallenge ? 'Code expires in' : 'Code expired'}
                      </span>
                      <span
                        className={cn(
                          'font-mono text-xs font-semibold',
                          hasActiveChallenge ? 'text-accent' : 'text-danger',
                        )}
                      >
                        {hasActiveChallenge ? formatCountdown(challengeRemainingMs) : '00:00'}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="firewall-otp" className="text-xs">
                        6-digit verification code
                      </Label>
                      <Input
                        id="firewall-otp"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="000000"
                        className="text-center font-mono text-base tracking-[0.35em]"
                        autoFocus
                      />
                    </div>

                    <div className="flex gap-2">
                      <Button
                        type="submit"
                        className="flex-1"
                        disabled={
                          !hasActiveChallenge ||
                          otpCode.length !== 6 ||
                          verifyCodeMutation.isPending
                        }
                      >
                        {verifyCodeMutation.isPending ? 'Verifying...' : 'Verify & Unlock'}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={
                          sendCodeMutation.isPending ||
                          (hasActiveChallenge && resendRemainingMs > 0)
                        }
                        onClick={() => {
                          setOtpCode('');
                          sendCodeMutation.mutate();
                        }}
                      >
                        {hasActiveChallenge && resendRemainingMs > 0
                          ? `Resend (${Math.ceil(resendRemainingMs / 1000)}s)`
                          : 'Resend code'}
                      </Button>
                    </div>
                  </form>
                )}
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      {unlocked && discovery && !connected ? (
        <Card className="border-warning/30 bg-warning/[0.04]">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm text-warning">
              <ShieldAlert className="h-4 w-4" />
              Firewall Bridge Not Connected
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs text-muted">
            <p>{discovery.bridgeError}</p>
            <div className="rounded-md border border-line bg-[#0a0c0f] p-3 font-mono text-[11px] text-ink">
              sudo ./install-ufw.sh
            </div>
          </CardContent>
        </Card>
      ) : null}

      {unlocked && connected && discovery ? (
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
          <TabsList className="flex-wrap">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="all">
              All Rules ({allRules.length})
            </TabsTrigger>
            <TabsTrigger value="ufw">
              UFW ({ufwData?.rules.length ?? 0})
            </TabsTrigger>
            <TabsTrigger value="iptables">iptables</TabsTrigger>
            <TabsTrigger value="nftables">nftables</TabsTrigger>
            <TabsTrigger value="docker">
              Docker ({dockerUserRules.length + dockerManagedRules.length})
            </TabsTrigger>
            <TabsTrigger value="flow">Network Flow</TabsTrigger>
          </TabsList>

          {/* 1. OVERVIEW TAB */}
          <TabsContent value="overview" className="space-y-4">
            {discovery.dockerSummary.warnings.length > 0 ? (
              <Card className="border-danger/35 bg-danger/[0.05]">
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center gap-2 text-sm text-danger">
                    <ShieldAlert className="h-4 w-4" />
                    Docker Firewall Warning
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs text-muted">
                  {discovery.dockerSummary.warnings.map((w, idx) => (
                    <p key={idx} className="text-ink">
                      {w}
                    </p>
                  ))}
                  <Button size="sm" variant="outline" onClick={() => setActiveTab('docker')}>
                    Inspect Docker Chains
                  </Button>
                </CardContent>
              </Card>
            ) : null}

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Card>
                <CardContent className="pt-5">
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                    UFW Status
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-base font-semibold text-ink">
                    {caps?.ufwActive ? (
                      <>
                        <ShieldCheck className="h-4 w-4 text-success" />
                        Active
                      </>
                    ) : (
                      <>
                        <ShieldOff className="h-4 w-4 text-subtle" />
                        {caps?.ufwInstalled ? 'Inactive' : 'Not Installed'}
                      </>
                    )}
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-subtle">
                    in: {ufwData?.defaultIncoming ?? '-'} | out: {ufwData?.defaultOutgoing ?? '-'}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="pt-5">
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                    iptables / ip6tables
                  </div>
                  <div className="mt-1 text-base font-semibold text-ink">
                    {caps?.iptablesInstalled ? `Active (${caps.iptablesMode})` : 'Not Installed'}
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-subtle">
                    Tables: {caps?.tablesAvailable.join(', ') || 'none'}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="pt-5">
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                    nftables
                  </div>
                  <div className="mt-1 text-base font-semibold text-ink">
                    {caps?.nftablesActive
                      ? 'Active Ruleset'
                      : caps?.nftablesInstalled
                        ? 'Installed (Empty)'
                        : 'Not Installed'}
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-subtle">
                    {nftChains.length} chain(s) discovered
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="pt-5">
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                    Docker Netfilter
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-base font-semibold text-ink">
                    <Container className="h-4 w-4 text-info" />
                    {discovery.dockerSummary.detected ? 'Detected' : 'Not Detected'}
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-subtle">
                    DOCKER-USER: {discovery.dockerSummary.dockerUserRules} rule(s)
                  </div>
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Network className="h-4 w-4 text-accent" />
                    Detected Network Interfaces
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  {(caps?.interfaces ?? []).map((iface) => (
                    <div
                      key={iface.name}
                      className="flex items-center justify-between rounded-md border border-line bg-[#0a0c0f] px-3 py-2"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            iface.state === 'up' ? 'bg-success' : 'bg-subtle',
                          )}
                        />
                        <span className="font-mono font-medium text-ink">{iface.name}</span>
                        <Badge className="border-line bg-white/[0.04] text-[10px] text-subtle">
                          {iface.kind ?? 'host'}
                        </Badge>
                      </div>
                      <span className="font-mono text-[11px] text-muted">
                        {iface.addresses.slice(0, 2).join(', ') || iface.state}
                      </span>
                    </div>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Info className="h-4 w-4 text-accent" />
                    Active vs Persistent Configuration
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-xs text-muted">
                  {(caps?.persistenceNotes ?? []).map((note, idx) => (
                    <div
                      key={idx}
                      className="rounded-md border border-line bg-[#0a0c0f] px-3 py-2"
                    >
                      {note}
                    </div>
                  ))}
                  <div className="rounded-md border border-line bg-[#0a0c0f] px-3 py-2">
                    Total discovered rules: <span className="font-mono text-ink">{allRules.length}</span>{' '}
                    across <span className="font-mono text-ink">{allChains.length}</span> chains.
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Audit Log & Snapshot Rollback */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <History className="h-4 w-4 text-accent" />
                  Audit Log &amp; Snapshot Rollback
                </CardTitle>
              </CardHeader>
              <CardContent>
                {!auditQuery.data || auditQuery.data.length === 0 ? (
                  <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-6 text-center text-xs text-subtle">
                    No firewall changes recorded yet. Every mutation automatically saves a
                    pre-change snapshot for rollback.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-line font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                          <th className="py-2 pr-3">When</th>
                          <th className="py-2 pr-3">Action</th>
                          <th className="py-2 pr-3">Backend</th>
                          <th className="py-2 pr-3">Summary</th>
                          <th className="py-2 text-right">Rollback</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line/60">
                        {auditQuery.data.map((entry) => (
                          <tr key={entry.id} className="hover:bg-white/[0.02]">
                            <td className="py-2 pr-3 font-mono text-[11px] text-subtle">
                              {relativeTime(entry.createdAt)}
                            </td>
                            <td className="py-2 pr-3 font-mono text-ink">{entry.action}</td>
                            <td className="py-2 pr-3 font-mono text-muted">{entry.backend}</td>
                            <td className="py-2 pr-3 text-muted">
                              {entry.summary}
                              {entry.restoredAt ? (
                                <span className="ml-2 font-mono text-[10px] text-success">
                                  (restored)
                                </span>
                              ) : null}
                            </td>
                            <td className="py-2 text-right">
                              {entry.hasSnapshot ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-[11px]"
                                  disabled={anyMutating}
                                  onClick={() => setRestoreTargetId(entry.id)}
                                >
                                  <RotateCcw className="mr-1 h-3 w-3" />
                                  Restore
                                </Button>
                              ) : (
                                '-'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* 2. ALL RULES TAB */}
          <TabsContent value="all" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Layers className="h-4 w-4 text-accent" />
                      All Discovered Firewall Rules
                    </CardTitle>
                    <p className="mt-1 text-xs text-subtle">
                      Click any rule row for a plain-English explanation of what it blocks or allows.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={allSearch}
                      onChange={(e) => setAllSearch(e.target.value)}
                      placeholder="Search chain, IP, port, interface..."
                      className="h-8 w-52 text-xs"
                    />
                    <Select value={backendFilter} onValueChange={setBackendFilter}>
                      <SelectTrigger className="h-8 w-32 text-xs">
                        <SelectValue placeholder="Backend" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Backends</SelectItem>
                        <SelectItem value="ufw">UFW</SelectItem>
                        <SelectItem value="iptables">iptables</SelectItem>
                        <SelectItem value="ip6tables">ip6tables</SelectItem>
                        <SelectItem value="nftables">nftables</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={originFilter} onValueChange={setOriginFilter}>
                      <SelectTrigger className="h-8 w-36 text-xs">
                        <SelectValue placeholder="Origin" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Origins</SelectItem>
                        <SelectItem value="docker">Docker</SelectItem>
                        <SelectItem value="ufw">UFW</SelectItem>
                        <SelectItem value="server-manager">Server Manager</SelectItem>
                        <SelectItem value="system">System</SelectItem>
                        <SelectItem value="unknown">Unknown</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={actionFilter} onValueChange={setActionFilter}>
                      <SelectTrigger className="h-8 w-28 text-xs">
                        <SelectValue placeholder="Action" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Actions</SelectItem>
                        <SelectItem value="DROP">DROP</SelectItem>
                        <SelectItem value="REJECT">REJECT</SelectItem>
                        <SelectItem value="ACCEPT">ACCEPT</SelectItem>
                        <SelectItem value="ALLOW">ALLOW</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {filteredAllRules.length === 0 ? (
                  <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-8 text-center text-xs text-subtle">
                    No rules match the current filters.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-line font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                          <th className="py-2 pr-3">Backend</th>
                          <th className="py-2 pr-3">Table / Chain</th>
                          <th className="py-2 pr-3">#</th>
                          <th className="py-2 pr-3">Action</th>
                          <th className="py-2 pr-3">Proto / Port</th>
                          <th className="py-2 pr-3">Source -&gt; Dest</th>
                          <th className="py-2 pr-3">Iface</th>
                          <th className="py-2 pr-3">Packets</th>
                          <th className="py-2 pr-3">Origin</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line/60">
                        {filteredAllRules.map((rule) => (
                          <tr
                            key={rule.id}
                            onClick={() => setExplainingRule(rule)}
                            className="cursor-pointer hover:bg-white/[0.03]"
                          >
                            <td className="py-2.5 pr-3 font-mono text-muted">
                              {rule.backend}
                              {rule.mirroredFrom ? (
                                <span
                                  className="ml-1 text-[10px] text-info"
                                  title={rule.mirroredFrom}
                                >
                                  (view)
                                </span>
                              ) : null}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-ink">
                              {rule.table}/{rule.chain}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-subtle">#{rule.position}</td>
                            <td className="py-2.5 pr-3">
                              <Badge className={actionBadgeTone(rule.action)}>{rule.action}</Badge>
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-muted">
                              {rule.protocol}
                              {rule.destinationPort ? `:${rule.destinationPort}` : ''}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-ink">
                              {rule.source} -&gt; {rule.destination}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-subtle">
                              {rule.inInterface ?? rule.outInterface ?? '*'}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-[11px] text-subtle">
                              {rule.packets !== null ? rule.packets.toLocaleString() : '-'}
                            </td>
                            <td className="py-2.5 pr-3">
                              <Badge className={originBadgeTone(rule.origin)}>
                                {rule.originLabel}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* 3. UFW TAB */}
          <TabsContent value="ufw" className="space-y-4">
            {!ufwData?.installed ? (
              <Card className="border-warning/30 bg-warning/[0.04]">
                <CardContent className="flex items-center gap-2 py-4 text-xs text-warning">
                  <AlertTriangle className="h-4 w-4" />
                  UFW is not installed on this machine.
                </CardContent>
              </Card>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-panel/70 px-4 py-3">
                  <div className="flex items-center gap-3">
                    <Badge
                      className={
                        ufwData.active
                          ? 'border-success/30 bg-success/10 text-success'
                          : 'border-line bg-white/[0.04] text-subtle'
                      }
                    >
                      {ufwData.active ? 'UFW Active' : 'UFW Inactive'}
                    </Badge>
                    <span className="text-xs text-muted">
                      {ufwData.rules.length} numbered rule(s)
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => reloadMutation.mutate()}
                      disabled={anyMutating}
                    >
                      Reload UFW
                    </Button>
                    {!ufwData.active ? (
                      <Button
                        size="sm"
                        onClick={() => setConfirmEnableOpen(true)}
                        disabled={anyMutating}
                      >
                        <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                        Enable UFW
                      </Button>
                    ) : null}
                  </div>
                </div>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Shield className="h-4 w-4 text-accent" />
                      Default Policies &amp; Logging
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                      <div className="space-y-1.5">
                        <Label className="text-xs">Incoming</Label>
                        <Select value={incoming} onValueChange={(v) => setIncoming(v as UfwPolicy)}>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {UFW_POLICIES.map((p) => (
                              <SelectItem key={p} value={p}>
                                {p}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">Outgoing</Label>
                        <Select value={outgoing} onValueChange={(v) => setOutgoing(v as UfwPolicy)}>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {UFW_POLICIES.map((p) => (
                              <SelectItem key={p} value={p}>
                                {p}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">Routed</Label>
                        <Select value={routed} onValueChange={(v) => setRouted(v as UfwPolicy)}>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {UFW_POLICIES.map((p) => (
                              <SelectItem key={p} value={p}>
                                {p}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">Logging</Label>
                        <Select
                          value={logging}
                          onValueChange={(v) => setLogging(v as UfwLoggingLevel)}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {UFW_LOGGING_LEVELS.map((lvl) => (
                              <SelectItem key={lvl} value={lvl}>
                                {lvl}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex items-end">
                        <Button
                          className="w-full"
                          onClick={() =>
                            defaultsMutation.mutate({ incoming, outgoing, routed, logging })
                          }
                          disabled={anyMutating}
                        >
                          Apply Defaults
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <CardTitle className="flex items-center justify-between text-sm">
                      <span className="flex items-center gap-2">
                        <Plus className="h-4 w-4 text-accent" />
                        Add UFW Rule
                      </span>
                      <div className="flex items-center gap-1 rounded-md border border-line bg-[#0a0c0f] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setRuleMode('port')}
                          className={cn(
                            'rounded px-2 py-1 transition-colors',
                            ruleMode === 'port'
                              ? 'bg-white/[0.08] text-ink'
                              : 'text-subtle hover:text-muted',
                          )}
                        >
                          Port / IP
                        </button>
                        <button
                          type="button"
                          onClick={() => setRuleMode('app')}
                          className={cn(
                            'rounded px-2 py-1 transition-colors',
                            ruleMode === 'app'
                              ? 'bg-white/[0.08] text-ink'
                              : 'text-subtle hover:text-muted',
                          )}
                        >
                          App Profile
                        </button>
                      </div>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <form
                      onSubmit={handleAddUfwRule}
                      className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
                    >
                      <div className="space-y-1.5">
                        <Label className="text-xs">Action</Label>
                        <Select
                          value={ruleAction}
                          onValueChange={(v) => setRuleAction(v as UfwRuleAction)}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {UFW_RULE_ACTIONS.map((a) => (
                              <SelectItem key={a} value={a}>
                                {a.toUpperCase()}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">Direction</Label>
                        <Select
                          value={direction}
                          onValueChange={(v) => setDirection(v as UfwDirection)}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {UFW_DIRECTIONS.map((d) => (
                              <SelectItem key={d} value={d}>
                                {d === 'route' ? 'ROUTED' : d.toUpperCase()}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {ruleMode === 'port' ? (
                        <>
                          <div className="space-y-1.5">
                            <Label className="text-xs">Protocol</Label>
                            <Select
                              value={protocol}
                              onValueChange={(v) => setProtocol(v as UfwProtocol)}
                            >
                              <SelectTrigger>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {UFW_PROTOCOLS.map((p) => (
                                  <SelectItem key={p} value={p}>
                                    {p.toUpperCase()}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-1.5">
                            <Label className="text-xs">Port or Range</Label>
                            <Input
                              value={port}
                              onChange={(e) => setPort(e.target.value)}
                              placeholder="22 or 8000:8100"
                            />
                          </div>
                        </>
                      ) : (
                        <div className="space-y-1.5 sm:col-span-2">
                          <Label className="text-xs">Application Profile</Label>
                          {ufwData.appProfiles.length ? (
                            <Select value={appProfile} onValueChange={setAppProfile}>
                              <SelectTrigger>
                                <SelectValue placeholder="Select UFW app profile" />
                              </SelectTrigger>
                              <SelectContent>
                                {ufwData.appProfiles.map((profile) => (
                                  <SelectItem key={profile} value={profile}>
                                    {profile}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : (
                            <Input
                              value={appProfile}
                              onChange={(e) => setAppProfile(e.target.value)}
                              placeholder="OpenSSH"
                            />
                          )}
                        </div>
                      )}
                      <div className="space-y-1.5">
                        <Label className="text-xs">From IP / CIDR</Label>
                        <Input
                          value={fromIp}
                          onChange={(e) => setFromIp(e.target.value)}
                          placeholder="any or 192.168.1.0/24"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">To IP / CIDR</Label>
                        <Input
                          value={toIp}
                          onChange={(e) => setToIp(e.target.value)}
                          placeholder="any"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">Interface (optional)</Label>
                        <Input
                          value={interfaceName}
                          onChange={(e) => setInterfaceName(e.target.value)}
                          placeholder="wlp0s20f3, eth0"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">Insert at # (optional)</Label>
                        <Input
                          type="number"
                          min={1}
                          value={insertAt}
                          onChange={(e) => setInsertAt(e.target.value)}
                          placeholder="Append"
                        />
                      </div>
                      <div className="space-y-1.5 sm:col-span-2 lg:col-span-3">
                        <Label className="text-xs">Comment (optional)</Label>
                        <Input
                          value={comment}
                          onChange={(e) => setComment(e.target.value)}
                          placeholder="e.g. Allow SSH from office VPN"
                        />
                      </div>
                      <div className="flex items-end">
                        <Button type="submit" className="w-full" disabled={anyMutating}>
                          <Plus className="mr-1.5 h-3.5 w-3.5" />
                          Add Rule
                        </Button>
                      </div>
                    </form>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <CardTitle className="text-sm">Numbered UFW Rules</CardTitle>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          value={ufwSearch}
                          onChange={(e) => setUfwSearch(e.target.value)}
                          placeholder="Filter port, IP, comment..."
                          className="h-8 w-52 text-xs"
                        />
                        <div className="flex items-center gap-0.5 rounded-md border border-line bg-[#0a0c0f] p-0.5 text-[11px]">
                          {(['all', 'v4', 'v6'] as const).map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              onClick={() => setIpFilter(mode)}
                              className={cn(
                                'rounded px-2 py-1 uppercase transition-colors',
                                ipFilter === mode
                                  ? 'bg-white/[0.08] text-ink'
                                  : 'text-subtle hover:text-muted',
                              )}
                            >
                              {mode}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    {!ufwData.active ? (
                      <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-8 text-center text-xs text-subtle">
                        UFW is currently inactive. Enable UFW to enforce numbered rules.
                      </div>
                    ) : filteredUfwRules.length === 0 ? (
                      <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-8 text-center text-xs text-subtle">
                        No rules match your filter.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-line font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                              <th className="py-2 pr-3">#</th>
                              <th className="py-2 pr-3">Action</th>
                              <th className="py-2 pr-3">Dir</th>
                              <th className="py-2 pr-3">To</th>
                              <th className="py-2 pr-3">From</th>
                              <th className="py-2 pr-3">Interface</th>
                              <th className="py-2 pr-3">Comment</th>
                              <th className="py-2 text-right">Delete</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-line/60">
                            {filteredUfwRules.map((rule) => (
                              <tr key={rule.number} className="hover:bg-white/[0.02]">
                                <td className="py-2.5 pr-3 font-mono text-subtle">
                                  [{rule.number}]
                                </td>
                                <td className="py-2.5 pr-3">
                                  <Badge className={actionBadgeTone(rule.action)}>
                                    {rule.action}
                                  </Badge>
                                </td>
                                <td className="py-2.5 pr-3 font-mono uppercase text-muted">
                                  {rule.direction === 'route' ? 'ROUTED' : rule.direction}
                                </td>
                                <td className="py-2.5 pr-3 font-mono text-ink">{rule.to}</td>
                                <td className="py-2.5 pr-3 font-mono text-muted">{rule.from}</td>
                                <td className="py-2.5 pr-3 font-mono text-subtle">
                                  {rule.interfaceIn ?? rule.interfaceOut ?? '-'}
                                </td>
                                <td className="py-2.5 pr-3 text-subtle">
                                  {rule.comment ?? '-'}
                                </td>
                                <td className="py-2.5 text-right">
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-subtle hover:text-danger"
                                    onClick={() => setUfwDeleteTarget(rule.number)}
                                    disabled={anyMutating}
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </>
            )}
          </TabsContent>

          {/* 4. IPTABLES TAB */}
          <TabsContent value="iptables" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Activity className="h-4 w-4 text-accent" />
                    iptables / ip6tables Chains &amp; Rules
                  </CardTitle>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={iptFamily}
                      onValueChange={(v) => setIptFamily(v as 'ipv4' | 'ipv6')}
                    >
                      <SelectTrigger className="h-8 w-24 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ipv4">IPv4</SelectItem>
                        <SelectItem value="ipv6">IPv6</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select
                      value={iptTable}
                      onValueChange={(v) => {
                        setIptTable(v as IptablesTable);
                        setIptChainFilter('all');
                      }}
                    >
                      <SelectTrigger className="h-8 w-28 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {IPTABLES_TABLES.map((t) => (
                          <SelectItem key={t} value={t}>
                            {t}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select value={iptChainFilter} onValueChange={setIptChainFilter}>
                      <SelectTrigger className="h-8 w-44 text-xs">
                        <SelectValue placeholder="All Chains" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Chains</SelectItem>
                        {iptChainsForTable.map((c) => (
                          <SelectItem key={c.name} value={c.name}>
                            {c.name} ({c.ruleCount})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      size="sm"
                      onClick={() => {
                        setIptEditingRule(null);
                        setIptDefaultChain(
                          iptChainFilter !== 'all' ? iptChainFilter : 'DOCKER-USER',
                        );
                        setIptDialogOpen(true);
                      }}
                      disabled={anyMutating}
                    >
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      Add Rule
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {iptChainsForTable
                    .filter((c) => c.policy !== null)
                    .map((c) => (
                      <div
                        key={c.name}
                        className="flex items-center justify-between rounded-md border border-line bg-[#0a0c0f] px-3 py-2 text-xs"
                      >
                        <div>
                          <div className="font-mono font-medium text-ink">{c.name}</div>
                          <div className="font-mono text-[10px] text-subtle">
                            {c.packets?.toLocaleString() ?? 0} pkts (
                            {formatBytes(c.bytes ?? 0)})
                          </div>
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          className={cn(
                            'h-7 font-mono text-[10px]',
                            c.policy === 'DROP' ? 'border-danger/40 text-danger' : 'text-success',
                          )}
                          disabled={anyMutating}
                          onClick={() => {
                            if (
                              c.name === 'INPUT' ||
                              c.name === 'FORWARD' ||
                              c.name === 'OUTPUT' ||
                              c.name === 'PREROUTING' ||
                              c.name === 'POSTROUTING'
                            ) {
                              setPolicyTarget({
                                chain: c.name,
                                policy: c.policy === 'ACCEPT' ? 'DROP' : 'ACCEPT',
                              });
                            }
                          }}
                        >
                          {c.policy}
                        </Button>
                      </div>
                    ))}
                </div>

                {iptRulesForTable.length === 0 ? (
                  <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-8 text-center text-xs text-subtle">
                    No rules in {iptBackend} {iptTable}.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-line font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                          <th className="py-2 pr-3">#</th>
                          <th className="py-2 pr-3">Chain</th>
                          <th className="py-2 pr-3">Action</th>
                          <th className="py-2 pr-3">Proto</th>
                          <th className="py-2 pr-3">Source</th>
                          <th className="py-2 pr-3">Dest</th>
                          <th className="py-2 pr-3">Port</th>
                          <th className="py-2 pr-3">Iface</th>
                          <th className="py-2 pr-3">Pkts</th>
                          <th className="py-2 pr-3">Origin</th>
                          <th className="py-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line/60">
                        {iptRulesForTable.map((rule) => {
                          const chainTotal =
                            iptChainsForTable.find((c) => c.name === rule.chain)?.ruleCount ?? 1;
                          return renderIptablesRuleRow(rule, chainTotal);
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* 5. NFTABLES TAB */}
          <TabsContent value="nftables" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Add nftables Rule</CardTitle>
              </CardHeader>
              <CardContent>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    addNftMutation.mutate({
                      family: nftFamily,
                      table: nftTable.trim(),
                      chain: nftChain.trim(),
                      action: nftAction,
                      protocol: nftProto,
                      destinationPort: nftDport.trim() || undefined,
                      source: nftSrc.trim() || undefined,
                      comment: nftComment.trim() || undefined,
                    });
                  }}
                  className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
                >
                  <div className="space-y-1.5">
                    <Label className="text-xs">Family</Label>
                    <Select
                      value={nftFamily}
                      onValueChange={(v) => setNftFamily(v as 'ip' | 'ip6' | 'inet')}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="inet">inet</SelectItem>
                        <SelectItem value="ip">ip</SelectItem>
                        <SelectItem value="ip6">ip6</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Table</Label>
                    <Input
                      required
                      value={nftTable}
                      onChange={(e) => setNftTable(e.target.value)}
                      placeholder="filter"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Chain</Label>
                    <Input
                      required
                      value={nftChain}
                      onChange={(e) => setNftChain(e.target.value)}
                      placeholder="input"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Action</Label>
                    <Select
                      value={nftAction}
                      onValueChange={(v) =>
                        setNftAction(v as 'accept' | 'drop' | 'reject' | 'return')
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="accept">accept</SelectItem>
                        <SelectItem value="drop">drop</SelectItem>
                        <SelectItem value="reject">reject</SelectItem>
                        <SelectItem value="return">return</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Protocol</Label>
                    <Select
                      value={nftProto}
                      onValueChange={(v) => setNftProto(v as 'tcp' | 'udp')}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="tcp">tcp</SelectItem>
                        <SelectItem value="udp">udp</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Port (optional)</Label>
                    <Input
                      value={nftDport}
                      onChange={(e) => setNftDport(e.target.value)}
                      placeholder="443"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">Source IP / CIDR (optional)</Label>
                    <Input
                      value={nftSrc}
                      onChange={(e) => setNftSrc(e.target.value)}
                      placeholder="any"
                    />
                  </div>
                  <div className="flex items-end">
                    <Button type="submit" className="w-full" disabled={anyMutating}>
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      Add nft Rule
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">nftables Ruleset ({nftRules.length} rules)</CardTitle>
              </CardHeader>
              <CardContent>
                {nftRules.length === 0 ? (
                  <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-8 text-center text-xs text-subtle">
                    No nftables rules detected.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-line font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                          <th className="py-2 pr-3">Table / Chain</th>
                          <th className="py-2 pr-3">Handle</th>
                          <th className="py-2 pr-3">Action</th>
                          <th className="py-2 pr-3">Proto / Port</th>
                          <th className="py-2 pr-3">Source -&gt; Dest</th>
                          <th className="py-2 pr-3">Note</th>
                          <th className="py-2 text-right">Delete</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line/60">
                        {nftRules.map((rule) => {
                          const [fam, tbl] = rule.table.split('/');
                          return (
                            <tr
                              key={rule.id}
                              onClick={() => setExplainingRule(rule)}
                              className="cursor-pointer hover:bg-white/[0.03]"
                            >
                              <td className="py-2.5 pr-3 font-mono text-ink">
                                {rule.table}/{rule.chain}
                              </td>
                              <td className="py-2.5 pr-3 font-mono text-subtle">
                                #{rule.handle ?? rule.position}
                              </td>
                              <td className="py-2.5 pr-3">
                                <Badge className={actionBadgeTone(rule.action)}>
                                  {rule.action}
                                </Badge>
                              </td>
                              <td className="py-2.5 pr-3 font-mono text-muted">
                                {rule.protocol}
                                {rule.destinationPort ? `:${rule.destinationPort}` : ''}
                              </td>
                              <td className="py-2.5 pr-3 font-mono text-ink">
                                {rule.source} -&gt; {rule.destination}
                              </td>
                              <td className="py-2.5 pr-3 text-[11px] text-info">
                                {rule.mirroredFrom ?? rule.originLabel}
                              </td>
                              <td
                                className="py-2.5 text-right"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {rule.handle && fam && tbl && (fam === 'ip' || fam === 'ip6' || fam === 'inet') ? (
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-subtle hover:text-danger"
                                    disabled={anyMutating}
                                    onClick={() =>
                                      deleteNftMutation.mutate({
                                        family: fam,
                                        table: tbl,
                                        chain: rule.chain,
                                        handle: rule.handle as number,
                                      })
                                    }
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                ) : null}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* 6. DOCKER TAB */}
          <TabsContent value="docker" className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Container className="h-4 w-4 text-info" />
                      DOCKER-USER (User-Managed Docker Rules)
                    </CardTitle>
                    <p className="mt-1 text-xs text-subtle">
                      DOCKER-USER is evaluated before Docker&apos;s automatic rules. Add or remove
                      custom container access rules here safely.
                    </p>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => {
                      setIptEditingRule(null);
                      setIptDefaultChain('DOCKER-USER');
                      setIptDialogOpen(true);
                    }}
                    disabled={anyMutating}
                  >
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    Add DOCKER-USER Rule
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {dockerUserRules.length === 0 ? (
                  <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-8 text-center text-xs text-subtle">
                    No DOCKER-USER rules detected.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-line font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                          <th className="py-2 pr-3">#</th>
                          <th className="py-2 pr-3">Chain</th>
                          <th className="py-2 pr-3">Action</th>
                          <th className="py-2 pr-3">Proto</th>
                          <th className="py-2 pr-3">Source</th>
                          <th className="py-2 pr-3">Dest</th>
                          <th className="py-2 pr-3">Port</th>
                          <th className="py-2 pr-3">Iface</th>
                          <th className="py-2 pr-3">Pkts</th>
                          <th className="py-2 pr-3">Origin</th>
                          <th className="py-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line/60">
                        {dockerUserRules.map((rule) =>
                          renderIptablesRuleRow(rule, dockerUserRules.length),
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm text-warning">
                  <AlertTriangle className="h-4 w-4" />
                  Docker-Managed Chains (DOCKER, DOCKER-FORWARD, DOCKER-ISOLATION)
                </CardTitle>
                <p className="text-xs text-subtle">
                  Managed automatically by Docker Engine. Inspect rules here; avoid modifying them
                  unless you understand the container networking impact.
                </p>
              </CardHeader>
              <CardContent>
                {dockerManagedRules.length === 0 ? (
                  <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-8 text-center text-xs text-subtle">
                    No Docker-managed rules detected.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-line font-mono text-[10px] uppercase tracking-[0.12em] text-subtle">
                          <th className="py-2 pr-3">#</th>
                          <th className="py-2 pr-3">Chain</th>
                          <th className="py-2 pr-3">Action</th>
                          <th className="py-2 pr-3">Proto</th>
                          <th className="py-2 pr-3">Source</th>
                          <th className="py-2 pr-3">Dest</th>
                          <th className="py-2 pr-3">Port</th>
                          <th className="py-2 pr-3">Iface</th>
                          <th className="py-2 pr-3">Pkts</th>
                          <th className="py-2 pr-3">Origin</th>
                          <th className="py-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line/60">
                        {dockerManagedRules.map((rule) => {
                          const total = dockerManagedRules.filter(
                            (r) => r.chain === rule.chain && r.table === rule.table,
                          ).length;
                          return renderIptablesRuleRow(rule, total);
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* 7. NETWORK FLOW TAB */}
          <TabsContent value="flow">
            <NetworkFlowView flow={discovery.networkFlow} />
          </TabsContent>
        </Tabs>
      ) : null}

      {/* Rule Explainer Modal */}
      <RuleExplainerDialog rule={explainingRule} onClose={() => setExplainingRule(null)} />

      {/* Add / Edit iptables Rule Modal */}
      <IptablesRuleDialog
        open={iptDialogOpen}
        onOpenChange={setIptDialogOpen}
        editingRule={iptEditingRule}
        defaultChain={iptDefaultChain}
        defaultTable={iptTable}
        defaultFamily={iptFamily}
        isPending={addIptablesMutation.isPending || replaceIptablesMutation.isPending}
        onSubmitAdd={(p) => addIptablesMutation.mutateAsync(p)}
        onSubmitReplace={(p) => replaceIptablesMutation.mutateAsync(p)}
      />

      {/* Enable UFW confirmation */}
      <AlertDialog open={confirmEnableOpen} onOpenChange={setConfirmEnableOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Enable UFW Firewall?</AlertDialogTitle>
            <AlertDialogDescription>
              {hasSshAllowRule
                ? 'UFW will immediately begin enforcing your configured rules and default policies.'
                : 'Warning: no incoming SSH (port 22) ALLOW rule was detected. Enabling UFW with a default deny incoming policy may lock you out of SSH.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmEnableOpen(false);
                enableMutation.mutate();
              }}
            >
              Enable UFW
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete UFW rule confirmation */}
      <AlertDialog
        open={ufwDeleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setUfwDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete UFW rule #{ufwDeleteTarget}?</AlertDialogTitle>
            <AlertDialogDescription>
              Remaining rules will be renumbered by UFW after deletion.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (ufwDeleteTarget !== null) {
                  deleteUfwRuleMutation.mutate(ufwDeleteTarget);
                }
                setUfwDeleteTarget(null);
              }}
              className="bg-danger text-white hover:bg-danger/90"
            >
              Delete Rule
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete iptables rule confirmation */}
      <AlertDialog
        open={iptDeleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setIptDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {iptDeleteTarget?.table}/{iptDeleteTarget?.chain} rule #{iptDeleteTarget?.position}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {iptDeleteTarget?.chain.startsWith('DOCKER') &&
              iptDeleteTarget.chain !== 'DOCKER-USER'
                ? 'Warning: this rule is in a Docker-managed chain. Deleting it may break container networking.'
                : 'A pre-change snapshot will be saved so you can restore if needed.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (iptDeleteTarget) {
                  deleteIptablesMutation.mutate({
                    family: iptDeleteTarget.family === 'ipv6' ? 'ipv6' : 'ipv4',
                    table: (IPTABLES_TABLES.includes(iptDeleteTarget.table as IptablesTable)
                      ? iptDeleteTarget.table
                      : 'filter') as IptablesTable,
                    chain: iptDeleteTarget.chain,
                    position: iptDeleteTarget.position,
                  });
                }
                setIptDeleteTarget(null);
              }}
              className="bg-danger text-white hover:bg-danger/90"
            >
              Delete Rule
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Change iptables chain policy confirmation */}
      <AlertDialog
        open={policyTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPolicyTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Change {iptTable}/{policyTarget?.chain} policy to {policyTarget?.policy}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {policyTarget?.policy === 'DROP'
                ? 'Warning: setting default policy to DROP will drop all traffic not explicitly matched by an ACCEPT rule, which can lock out SSH or break Docker forwarding.'
                : 'Setting default policy to ACCEPT will allow unmatched traffic in this chain.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (policyTarget) {
                  setPolicyMutation.mutate({
                    family: iptFamily,
                    table: iptTable,
                    chain: policyTarget.chain,
                    policy: policyTarget.policy,
                  });
                }
                setPolicyTarget(null);
              }}
            >
              Confirm Policy Change
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Restore snapshot confirmation */}
      <AlertDialog
        open={restoreTargetId !== null}
        onOpenChange={(open) => {
          if (!open) setRestoreTargetId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore previous firewall snapshot?</AlertDialogTitle>
            <AlertDialogDescription>
              This runs iptables-restore / ip6tables-restore with the configuration captured before
              that change.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (restoreTargetId) {
                  restoreSnapshotMutation.mutate(restoreTargetId);
                }
                setRestoreTargetId(null);
              }}
            >
              Restore Snapshot
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
