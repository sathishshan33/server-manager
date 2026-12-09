import * as React from 'react';
import {
  AlertTriangle,
  KeyRound,
  Lock,
  Mail,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import {
  UFW_DIRECTIONS,
  UFW_LOGGING_LEVELS,
  UFW_POLICIES,
  UFW_PROTOCOLS,
  UFW_RULE_ACTIONS,
  type UfwDirection,
  type UfwLoggingLevel,
  type UfwPolicy,
  type UfwProtocol,
  type UfwRuleAction,
} from '@server-manager/shared';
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
import {
  useAddFirewallRule,
  useDeleteFirewallRule,
  useEnableFirewall,
  useFirewallStatus,
  useFirewallTwoFactorStatus,
  useLockFirewall,
  useReloadFirewall,
  useSendFirewallCode,
  useUpdateFirewallDefaults,
  useVerifyFirewallCode,
} from '@/hooks/use-firewall';
import { cn } from '@/lib/utils';

function actionBadgeTone(action: string): string {
  const upper = action.toUpperCase();
  if (upper.startsWith('ALLOW')) return 'border-success/30 bg-success/10 text-success';
  if (upper.startsWith('LIMIT')) return 'border-warning/30 bg-warning/10 text-warning';
  return 'border-danger/30 bg-danger/10 text-danger';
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

  const statusQuery = useFirewallStatus(unlocked);
  const enableMutation = useEnableFirewall();
  const reloadMutation = useReloadFirewall();
  const defaultsMutation = useUpdateFirewallDefaults();
  const addRuleMutation = useAddFirewallRule();
  const deleteRuleMutation = useDeleteFirewallRule();

  const data = statusQuery.data;
  const connected = data?.bridgeConnected ?? false;
  const installed = data?.installed ?? false;

  // Defaults form
  const [incoming, setIncoming] = React.useState<UfwPolicy>('deny');
  const [outgoing, setOutgoing] = React.useState<UfwPolicy>('allow');
  const [routed, setRouted] = React.useState<UfwPolicy>('deny');
  const [logging, setLogging] = React.useState<UfwLoggingLevel>('low');

  React.useEffect(() => {
    if (!data) return;
    if (data.defaultIncoming) setIncoming(data.defaultIncoming);
    if (data.defaultOutgoing) setOutgoing(data.defaultOutgoing);
    if (data.defaultRouted) setRouted(data.defaultRouted);
    if (data.logging) setLogging(data.logging);
  }, [data]);

  // Add rule form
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

  // Rule table filters
  const [search, setSearch] = React.useState('');
  const [ipFilter, setIpFilter] = React.useState<'all' | 'v4' | 'v6'>('all');

  // Confirmation dialogs
  const [confirmEnableOpen, setConfirmEnableOpen] = React.useState(false);
  const [deleteTarget, setDeleteTarget] = React.useState<number | null>(null);

  const anyMutating =
    enableMutation.isPending ||
    reloadMutation.isPending ||
    defaultsMutation.isPending ||
    addRuleMutation.isPending ||
    deleteRuleMutation.isPending;

  const hasSshAllowRule = React.useMemo(
    () =>
      (data?.rules ?? []).some(
        (r) =>
          r.action === 'ALLOW' &&
          r.direction === 'in' &&
          (/\b22\b/.test(r.to) || /ssh/i.test(r.to)),
      ),
    [data?.rules],
  );

  const filteredRules = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.rules ?? []).filter((rule) => {
      if (ipFilter === 'v4' && rule.ipv6) return false;
      if (ipFilter === 'v6' && !rule.ipv6) return false;
      if (!q) return true;
      return (
        rule.to.toLowerCase().includes(q) ||
        rule.from.toLowerCase().includes(q) ||
        rule.action.toLowerCase().includes(q) ||
        (rule.comment ?? '').toLowerCase().includes(q) ||
        (rule.interfaceIn ?? '').toLowerCase().includes(q) ||
        (rule.interfaceOut ?? '').toLowerCase().includes(q)
      );
    });
  }, [data?.rules, ipFilter, search]);

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedInsert = insertAt.trim() ? Number(insertAt.trim()) : undefined;
    await addRuleMutation.mutateAsync({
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

  return (
    <div className="space-y-6">
      <PageHeader
        title="Firewall (UFW)"
        description="Manage Uncomplicated Firewall rules, default policies, and logging via the privileged root bridge."
        actions={
          unlocked ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => statusQuery.refetch()}
                disabled={statusQuery.isFetching}
              >
                <RefreshCw
                  className={cn('mr-1.5 h-3.5 w-3.5', statusQuery.isFetching && 'animate-spin')}
                />
                Refresh
              </Button>
              {connected && installed ? (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => reloadMutation.mutate()}
                    disabled={anyMutating}
                  >
                    Reload
                  </Button>
                  {!data?.active ? (
                    <Button
                      size="sm"
                      onClick={() => setConfirmEnableOpen(true)}
                      disabled={anyMutating}
                    >
                      <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                      Enable UFW
                    </Button>
                  ) : null}
                </>
              ) : null}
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
              <div className="text-subtle">Checking Firewall 2FA status…</div>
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
                    {sendCodeMutation.isPending ? 'Sending code…' : 'Send 6-digit code'}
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
                        {verifyCodeMutation.isPending ? 'Verifying…' : 'Verify & Unlock'}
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

      {unlocked && data && !connected ? (
        <Card className="border-warning/30 bg-warning/[0.04]">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm text-warning">
              <ShieldAlert className="h-4 w-4" />
              UFW Bridge Not Connected
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-xs text-muted">
            <p>{data.bridgeError}</p>
            <div className="rounded-md border border-line bg-[#0a0c0f] p-3 font-mono text-[11px] text-ink">
              sudo ./install-ufw.sh
            </div>
            <p className="text-subtle">
              This installs <code className="text-ink">server-manager-ufw.service</code> as a
              separate root-owned systemd service listening on a local Unix socket so{' '}
              <code className="text-ink">server-manager</code> stays unprivileged.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {unlocked && data && connected && !installed ? (
        <Card className="border-warning/30 bg-warning/[0.04]">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm text-warning">
              <AlertTriangle className="h-4 w-4" />
              UFW Not Installed
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted">
            The bridge is connected, but <code className="text-ink">ufw</code> was not found on
            this machine. Install it with <code className="text-ink">sudo apt install ufw</code>.
          </CardContent>
        </Card>
      ) : null}

      {unlocked && connected && installed ? (
        <>
          {/* Status summary */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardContent className="flex items-center justify-between pt-5">
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                    Status
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-base font-semibold text-ink">
                    {data?.active ? (
                      <>
                        <ShieldCheck className="h-4 w-4 text-success" />
                        Active
                      </>
                    ) : (
                      <>
                        <ShieldOff className="h-4 w-4 text-subtle" />
                        Inactive
                      </>
                    )}
                  </div>
                </div>
                <Badge
                  className={
                    data?.active
                      ? 'border-success/30 bg-success/10 text-success'
                      : 'border-line bg-white/[0.04] text-subtle'
                  }
                >
                  {data?.active ? 'Enforcing' : 'Off'}
                </Badge>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-5">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                  Default Incoming
                </div>
                <div className="mt-1 font-mono text-base font-semibold uppercase text-ink">
                  {data?.defaultIncoming ?? '-'}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-5">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                  Default Outgoing
                </div>
                <div className="mt-1 font-mono text-base font-semibold uppercase text-ink">
                  {data?.defaultOutgoing ?? '-'}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-5">
                <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-subtle">
                  Active Rules
                </div>
                <div className="mt-1 font-mono text-base font-semibold text-ink">
                  {data?.rules.length ?? 0}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Defaults & Logging */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Shield className="h-4 w-4 text-accent" />
                Default Policies & Logging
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

          {/* Add Rule */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center justify-between text-sm">
                <span className="flex items-center gap-2">
                  <Plus className="h-4 w-4 text-accent" />
                  Add Firewall Rule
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
              <form onSubmit={handleAddRule} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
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
                    {data?.appProfiles.length ? (
                      <Select value={appProfile} onValueChange={setAppProfile}>
                        <SelectTrigger>
                          <SelectValue placeholder="Select UFW app profile" />
                        </SelectTrigger>
                        <SelectContent>
                          {data.appProfiles.map((profile) => (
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
                    placeholder="eth0, wg0, tailscale0"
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

          {/* Rules Table */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <CardTitle className="text-sm">Numbered Rules</CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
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
              {!data?.active ? (
                <div className="rounded-md border border-line bg-[#0a0c0f] px-4 py-8 text-center text-xs text-subtle">
                  UFW is currently inactive. Enable UFW to view and enforce numbered rules.
                </div>
              ) : filteredRules.length === 0 ? (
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
                      {filteredRules.map((rule) => (
                        <tr key={rule.number} className="hover:bg-white/[0.02]">
                          <td className="py-2.5 pr-3 font-mono text-subtle">[{rule.number}]</td>
                          <td className="py-2.5 pr-3">
                            <Badge className={actionBadgeTone(rule.action)}>{rule.action}</Badge>
                          </td>
                          <td className="py-2.5 pr-3 font-mono uppercase text-muted">
                            {rule.direction === 'route' ? 'ROUTED' : rule.direction}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-ink">{rule.to}</td>
                          <td className="py-2.5 pr-3 font-mono text-muted">{rule.from}</td>
                          <td className="py-2.5 pr-3 font-mono text-subtle">
                            {rule.interfaceIn ?? rule.interfaceOut ?? '-'}
                          </td>
                          <td className="py-2.5 pr-3 text-subtle">{rule.comment ?? '-'}</td>
                          <td className="py-2.5 text-right">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-subtle hover:text-danger"
                              onClick={() => setDeleteTarget(rule.number)}
                              disabled={anyMutating}
                              title={`Delete rule #${rule.number}`}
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
      ) : null}

      {/* Enable UFW confirmation (SSH lockout warning) */}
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

      {/* Delete rule confirmation */}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete rule #{deleteTarget}?</AlertDialogTitle>
            <AlertDialogDescription>
              Remaining rules will be renumbered by UFW after deletion.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteTarget !== null) {
                  deleteRuleMutation.mutate(deleteTarget);
                }
                setDeleteTarget(null);
              }}
              className="bg-danger text-white hover:bg-danger/90"
            >
              Delete Rule
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
