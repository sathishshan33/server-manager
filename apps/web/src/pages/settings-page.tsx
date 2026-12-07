import * as React from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  Cpu,
  Database,
  Download,
  HardDrive,
  KeyRound,
  Layers,
  LockKeyhole,
  LogOut,
  Mail,
  MemoryStick,
  RefreshCw,
  RotateCcw,
  Save,
  ServerCog,
  ShieldCheck,
  Timer,
  Wrench,
} from 'lucide-react';
import type { DaemonInfo, ManagerSettings, SystemMetrics } from '@server-manager/shared';
import { PageHeader } from '@/components/layout/page-header';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/use-auth';
import { useManagerSettings, useOverview } from '@/hooks/use-queries';
import { useUpdateSettings } from '@/hooks/use-project-actions';
import { useRunMaintenance } from '@/hooks/use-uptime';
import { api } from '@/lib/api';
import { cn, formatBytes, formatUptime } from '@/lib/utils';

const SECTIONS = [
  { id: 'logs', label: 'Logs & metrics', icon: Layers },
  { id: 'supervision', label: 'Supervision', icon: Activity },
  { id: 'security', label: 'Security', icon: ShieldCheck },
  { id: 'system', label: 'System', icon: ServerCog },
  { id: 'database', label: 'Database', icon: Database },
  { id: 'maintenance', label: 'Maintenance', icon: Wrench },
  { id: 'account', label: 'Account', icon: KeyRound },
] as const;

type SectionId = (typeof SECTIONS)[number]['id'];
type SetSetting = <K extends keyof ManagerSettings>(
  key: K,
  value: ManagerSettings[K],
) => void;

export function SettingsPage() {
  const overview = useOverview();
  const settingsQuery = useManagerSettings();
  const updateSettings = useUpdateSettings();
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [form, setForm] = React.useState<ManagerSettings | null>(null);
  const [preparingBackup, setPreparingBackup] = React.useState(false);

  React.useEffect(() => {
    if (settingsQuery.data) setForm(settingsQuery.data);
  }, [settingsQuery.data]);

  const requested = searchParams.get('section');
  const activeSection: SectionId = SECTIONS.some((section) => section.id === requested)
    ? (requested as SectionId)
    : 'logs';

  const setSection = (section: SectionId) => {
    const next = new URLSearchParams(searchParams);
    next.set('section', section);
    setSearchParams(next, { replace: true });
  };

  const set: SetSetting = (key, value) => {
    setForm((current) => (current ? { ...current, [key]: value } : current));
  };

  const dirty = React.useMemo(
    () =>
      Boolean(
        form &&
          settingsQuery.data &&
          JSON.stringify(form) !== JSON.stringify(settingsQuery.data),
      ),
    [form, settingsQuery.data],
  );

  const save = async () => {
    if (!form || updateSettings.isPending) return;
    try {
      await updateSettings.mutateAsync(form);
    } catch {
      // The mutation reports the failure with a toast.
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const prepareBackup = async () => {
    if (preparingBackup) return;
    setPreparingBackup(true);
    try {
      const dump = await api.settings.prepareDatabaseDump();
      const anchor = document.createElement('a');
      anchor.href = dump.downloadUrl;
      anchor.download = dump.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (error) {
      toast.error('Database backup failed', {
        description: error instanceof Error ? error.message : 'Unknown error',
      });
    } finally {
      setPreparingBackup(false);
    }
  };

  const daemon = overview.data?.daemon;
  const system = overview.data?.system;

  return (
    <div className="animate-fade-in">
      <PageHeader
        eyebrow="Configuration"
        title="Settings"
        description="Daemon status, retention limits, process supervision defaults, and operator security."
        actions={
          <Button
            onClick={() => void save()}
            disabled={!form || !dirty || updateSettings.isPending}
          >
            {updateSettings.isPending ? (
              <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            Save changes
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-5">
        <aside className="lg:sticky lg:top-[68px] lg:self-start">
          <nav
            aria-label="Settings sections"
            className="flex items-center gap-1 overflow-x-auto rounded-lg border border-line bg-panel/60 p-1 lg:flex-col lg:items-stretch lg:overflow-visible"
          >
            <div className="hidden px-2.5 pb-1.5 pt-1 font-mono text-[9px] uppercase tracking-[0.12em] text-subtle lg:block">
              Settings
            </div>
            {SECTIONS.map((section) => {
              const Icon = section.icon;
              const active = section.id === activeSection;
              return (
                <button
                  key={section.id}
                  type="button"
                  onClick={() => setSection(section.id)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex shrink-0 items-center gap-2 rounded-[5px] px-2.5 py-2 text-left text-[11.5px] font-medium transition-colors lg:w-full',
                    active
                      ? 'bg-elevated text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]'
                      : 'text-subtle hover:bg-white/[0.03] hover:text-muted',
                  )}
                >
                  <Icon
                    className={cn(
                      'h-3.5 w-3.5 shrink-0',
                      active ? 'text-accent' : 'text-subtle/70',
                    )}
                    strokeWidth={1.8}
                  />
                  <span className="whitespace-nowrap">{section.label}</span>
                </button>
              );
            })}
          </nav>

          {daemon ? (
            <div className="mt-3 hidden rounded-lg border border-line bg-panel/40 p-3 lg:block">
              <div className="flex items-center gap-2 text-[10px] text-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-success shadow-[0_0_7px_rgba(94,234,212,0.5)]" />
                Daemon online
              </div>
              <div className="mt-1.5 font-mono text-[9px] text-subtle">
                v{daemon.version} · PID {daemon.pid}
              </div>
            </div>
          ) : null}
        </aside>

        <div className="min-w-0 max-w-[980px]">
          {activeSection === 'logs' ? (
            <LogsSection form={form} set={set} />
          ) : activeSection === 'supervision' ? (
            <SupervisionSection form={form} set={set} />
          ) : activeSection === 'security' ? (
            <SecuritySection daemon={daemon} form={form} set={set} />
          ) : activeSection === 'system' ? (
            <SystemSection daemon={daemon} system={system} />
          ) : activeSection === 'database' ? (
            <DatabaseSection
              preparingBackup={preparingBackup}
              onPrepareBackup={() => void prepareBackup()}
            />
          ) : activeSection === 'maintenance' ? (
            <MaintenanceSection />
          ) : (
            <AccountSection username={user?.username} onLogout={() => void handleLogout()} />
          )}
        </div>
      </div>
    </div>
  );
}

function LogsSection({ form, set }: { form: ManagerSettings | null; set: SetSetting }) {
  if (!form) return <SettingsLoading />;

  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b border-line/70 pb-3.5">
        <CardTitle>Retention &amp; rotation</CardTitle>
        <p className="text-[10.5px] leading-5 text-subtle">
          Application logs live on disk. Rotation keeps running processes attached while old files
          are pruned.
        </p>
      </CardHeader>
      <div className="divide-y divide-line/50">
        <NumberSetting
          id="log-retention"
          title="Log retention"
          description="Delete log files older than this."
          value={form.logRetentionDays}
          min={1}
          max={365}
          unit="days"
          onChange={(value) => set('logRetentionDays', value)}
        />
        <NumberSetting
          id="log-max-files"
          title="Files per stream"
          description="Rotated copies kept for stdout and stderr."
          value={form.logMaxFiles}
          min={1}
          max={100}
          unit="files"
          onChange={(value) => set('logMaxFiles', value)}
        />
        <NumberSetting
          id="log-max-size"
          title="Rotate after"
          description="Size threshold before an active log file rotates."
          value={Math.round(form.logMaxFileBytes / (1024 * 1024))}
          min={1}
          max={500}
          unit="MiB"
          onChange={(value) => set('logMaxFileBytes', Math.max(1, value) * 1024 * 1024)}
        />
        <NumberSetting
          id="metrics-retention"
          title="Metrics retention"
          description="How long CPU and memory samples are kept."
          value={form.metricsRetentionHours}
          min={1}
          max={2160}
          unit="hours"
          onChange={(value) => set('metricsRetentionHours', value)}
        />
      </div>
    </Card>
  );
}

function SupervisionSection({ form, set }: { form: ManagerSettings | null; set: SetSetting }) {
  if (!form) return <SettingsLoading />;

  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b border-line/70 pb-3.5">
        <CardTitle>Process supervision</CardTitle>
        <p className="text-[10.5px] leading-5 text-subtle">
          Global defaults applied by the daemon when supervising project runners.
        </p>
      </CardHeader>
      <div className="divide-y divide-line/50">
        <ToggleSetting
          title="Automatic restarts"
          description="Let the supervisor restart crashed processes according to each project policy."
          checked={form.autoRestartEnabled}
          onCheckedChange={(checked) => set('autoRestartEnabled', checked)}
        />
        <NumberSetting
          id="stop-timeout"
          title="Default graceful stop timeout"
          description="SIGTERM, then SIGKILL after this timeout. New projects inherit this value."
          value={form.defaultStopTimeoutMs}
          min={500}
          max={120000}
          step={500}
          unit="ms"
          onChange={(value) => set('defaultStopTimeoutMs', value)}
        />
      </div>
    </Card>
  );
}

function SecuritySection({
  daemon,
  form,
  set,
}: {
  daemon: DaemonInfo | undefined;
  form: ManagerSettings | null;
  set: SetSetting;
}) {
  return (
    <div className="space-y-4">
      <Card className="overflow-hidden">
        <CardHeader className="border-b border-line/70 pb-3.5">
          <CardTitle className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-accent" />
            Firewall Email 2FA
          </CardTitle>
          <p className="text-[10.5px] leading-5 text-subtle">
            6-digit verification codes are sent to this email when unlocking the Firewall tab.
            Requires SMTP variables (<code className="text-muted">SERVER_MANAGER_SMTP_HOST</code>, etc.) in <code className="text-muted">.env</code>.
          </p>
        </CardHeader>
        <CardContent className="space-y-2 p-4">
          <Label htmlFor="firewall-2fa-email" className="text-xs">
            2FA recipient email
          </Label>
          <Input
            id="firewall-2fa-email"
            type="email"
            value={form?.firewallTwoFactorEmail ?? ''}
            onChange={(e) => set('firewallTwoFactorEmail', e.target.value)}
            placeholder="admin@example.com"
            disabled={!form}
            className="max-w-md"
          />
          <p className="text-[10.5px] text-subtle">
            Stored in the database settings JSON. Click <span className="text-muted">Save changes</span> above after editing.
          </p>
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
      <CardHeader className="border-b border-line/70 pb-3.5">
        <CardTitle>Security posture</CardTitle>
        <p className="text-[10.5px] leading-5 text-subtle">
          How this daemon, its sessions, and project secrets are protected.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 p-4">
        <SecurityRow
          icon={LockKeyhole}
          title="Localhost binding"
          value={daemon ? `${daemon.host}:${daemon.port}` : '-'}
          ok={daemon?.host === '127.0.0.1' || daemon?.host === 'localhost'}
          note={
            daemon?.host === '127.0.0.1' || daemon?.host === 'localhost'
              ? 'Only reachable from this machine unless proxied.'
              : 'The daemon is bound to a non-loopback address. Ensure a firewall and TLS proxy protect it.'
          }
        />
        <SecurityRow
          icon={KeyRound}
          title="Authentication"
          value="bcrypt + MySQL sessions"
          ok
          note="Single operator account. Session cookies are httpOnly and SameSite=strict."
        />
        <SecurityRow
          icon={ShieldCheck}
          title="Environment secrets"
          value="AES-256-GCM at rest"
          ok
          note="Secrets are masked in API responses and redacted from captured output."
        />
        <SecurityRow
          icon={ShieldCheck}
          title="Command execution"
          value="spawn without a shell"
          ok
          note="Shell metacharacters are rejected. Signalling requires PID + start-time + session validation."
        />
      </CardContent>
    </Card>
    </div>
  );
}

function SystemSection({
  daemon,
  system,
}: {
  daemon: DaemonInfo | undefined;
  system: SystemMetrics | undefined;
}) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card className="overflow-hidden">
        <CardHeader className="border-b border-line/70 pb-3.5">
          <CardTitle>Daemon</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <SettingRow icon={ServerCog} label="Version" value={daemon?.version ?? '-'} />
          <SettingRow icon={Cpu} label="PID" value={daemon ? String(daemon.pid) : '-'} />
          <SettingRow
            icon={Timer}
            label="Uptime"
            value={daemon ? formatUptime(daemon.uptimeSeconds) : '-'}
          />
          <SettingRow
            icon={RotateCcw}
            label="Shutdown mode"
            value={daemon?.shutdownMode ?? '-'}
          />
          <SettingRow icon={Database} label="Database" value="MySQL · connected" />
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="border-b border-line/70 pb-3.5">
          <CardTitle>Host</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <SettingRow icon={ServerCog} label="Platform" value={system?.platform ?? '-'} />
          <SettingRow icon={Cpu} label="Architecture" value={system?.arch ?? '-'} />
          <SettingRow
            icon={Cpu}
            label="CPU cores"
            value={system ? String(system.cpuCores) : '-'}
          />
          <SettingRow
            icon={MemoryStick}
            label="Memory"
            value={
              system
                ? `${formatBytes(system.memoryUsedBytes)} / ${formatBytes(system.memoryTotalBytes)}`
                : '-'
            }
          />
          <SettingRow
            icon={HardDrive}
            label="Node runtime"
            value={system?.nodeVersion ?? '-'}
          />
        </CardContent>
      </Card>
    </div>
  );
}

function DatabaseSection({
  preparingBackup,
  onPrepareBackup,
}: {
  preparingBackup: boolean;
  onPrepareBackup: () => void;
}) {
  return (
    <Card>
      <CardHeader className="border-b border-line/70 pb-3.5">
        <CardTitle>Database backup</CardTitle>
        <p className="text-[10.5px] leading-5 text-subtle">
          Create a consistent MySQL dump and download it to this browser. Files are retained until
          the next cleanup cycle.
        </p>
      </CardHeader>
      <CardContent className="p-4">
        <div className="flex flex-col gap-3 rounded-md border border-line bg-white/[0.012] p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="text-[11.5px] font-medium text-muted">Full SQL dump</div>
            <p className="mt-0.5 text-[10.5px] leading-4 text-subtle">
              Includes projects, deployments, logs metadata, settings, and uptime history.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="shrink-0"
            onClick={onPrepareBackup}
            disabled={preparingBackup}
          >
            {preparingBackup ? (
              <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {preparingBackup ? 'Preparing backup' : 'Download SQL backup'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function MaintenanceSection() {
  const runMaintenance = useRunMaintenance();

  return (
    <Card className="overflow-hidden">
      <CardHeader className="border-b border-line/70 pb-3.5">
        <CardTitle>Scheduled maintenance</CardTitle>
        <p className="text-[10.5px] leading-5 text-subtle">
          Runs automatically every day at midnight. Trigger it now if you need it sooner.
        </p>
      </CardHeader>
      <div className="divide-y divide-line/50">
        <div className="flex gap-3 px-4 py-3.5">
          <div className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded border border-line bg-elevated">
            <Layers className="h-3 w-3 text-subtle" />
          </div>
          <div className="min-w-0">
            <div className="text-[11.5px] font-medium text-muted">Archive old uptime checks</div>
            <p className="mt-0.5 text-[10.5px] leading-5 text-subtle">
              Move checks older than 365 days from the hot table into the archive table.
            </p>
          </div>
        </div>
        <div className="flex gap-3 px-4 py-3.5">
          <div className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded border border-line bg-elevated">
            <Database className="h-3 w-3 text-subtle" />
          </div>
          <div className="min-w-0">
            <div className="text-[11.5px] font-medium text-muted">Delete old database backups</div>
            <p className="mt-0.5 text-[10.5px] leading-5 text-subtle">
              Remove <span className="font-mono text-[10px]">server-manager-backup-*.sql</span> files
              that are not currently downloading.
            </p>
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-3 border-t border-line/70 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="text-[11.5px] font-medium text-muted">Run maintenance now</div>
          <p className="mt-0.5 text-[10.5px] leading-5 text-subtle">
            Executes both tasks immediately.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          onClick={() => runMaintenance.mutate()}
          disabled={runMaintenance.isPending}
        >
          {runMaintenance.isPending ? (
            <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5" />
          )}
          {runMaintenance.isPending ? 'Running…' : 'Run now'}
        </Button>
      </div>
    </Card>
  );
}

function AccountSection({
  username,
  onLogout,
}: {
  username: string | undefined;
  onLogout: () => void;
}) {
  return (
    <Card>
      <CardHeader className="border-b border-line/70 pb-3.5">
        <CardTitle>Operator</CardTitle>
        <p className="text-[10.5px] leading-5 text-subtle">
          The single administrator account that can access this daemon.
        </p>
      </CardHeader>
      <CardContent className="p-4">
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-line-strong bg-elevated text-[11px] font-semibold uppercase text-muted">
            {username?.slice(0, 2) ?? 'AD'}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[12px] font-medium text-ink">{username}</div>
            <div className="text-[10px] text-subtle">Administrator</div>
          </div>
          <Button variant="outline" size="sm" className="ml-auto shrink-0" onClick={onLogout}>
            <LogOut className="h-3.5 w-3.5" />
            Sign out
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function NumberSetting({
  id,
  title,
  description,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  id: string;
  title: string;
  description: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  return (
    <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <Label
          htmlFor={id}
          className="normal-case tracking-normal text-[12px] font-medium text-ink"
        >
          {title}
        </Label>
        <p className="mt-0.5 text-[10.5px] leading-4 text-subtle">{description}</p>
      </div>
      <div className="relative w-full shrink-0 sm:w-[170px]">
        <Input
          id={id}
          type="number"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
          className="h-9 pr-14 text-right font-mono text-[12px]"
        />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[9px] uppercase tracking-wide text-subtle">
          {unit}
        </span>
      </div>
    </div>
  );
}

function ToggleSetting({
  title,
  description,
  checked,
  onCheckedChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3.5">
      <div className="min-w-0">
        <div className="text-[12px] font-medium text-ink">{title}</div>
        <p className="mt-0.5 text-[10.5px] leading-4 text-subtle">{description}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

function SettingsLoading() {
  return (
    <Card>
      <div className="py-12 text-center text-[11px] text-subtle">Loading settings…</div>
    </Card>
  );
}

function SecurityRow({
  icon: Icon,
  title,
  value,
  note,
  ok,
}: {
  icon: typeof ShieldCheck;
  title: string;
  value: string;
  note: string;
  ok: boolean;
}) {
  return (
    <div className="flex gap-3">
      <div className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded border border-line bg-elevated">
        <Icon className="h-3 w-3 text-subtle" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted">{title}</span>
          <span className={`font-mono text-[9px] ${ok ? 'text-success/80' : 'text-warning'}`}>
            {value}
          </span>
        </div>
        <p className="mt-0.5 text-[9.5px] leading-[1.7] text-subtle">{note}</p>
      </div>
    </div>
  );
}

function SettingRow({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof ServerCog;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-center gap-3 border-b border-line/50 px-4 py-2.5 last:border-b-0">
      <Icon className="h-3.5 w-3.5 shrink-0 text-subtle/60" />
      <span className="text-[10px] text-subtle">{label}</span>
      <span className="ml-auto max-w-[60%] truncate text-right font-mono text-[10px] text-muted">
        {value}
      </span>
    </div>
  );
}
