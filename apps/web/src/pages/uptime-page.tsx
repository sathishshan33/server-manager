import * as React from 'react';
import {
  Activity,
  AlertTriangle,
  Clock3,
  Gauge,
  HeartPulse,
  Play,
  RefreshCw,
  Server,
  Settings2,
  ShieldCheck,
  TimerReset,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { UptimeNetworkState, UptimeTimelinePoint } from '@server-manager/shared';
import { PageHeader } from '@/components/layout/page-header';
import { UptimeHistoryDialog } from '@/components/uptime/uptime-history-dialog';
import { UptimeSettingsDialog } from '@/components/uptime/uptime-settings-dialog';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useRunUptimeCheck,
  useUptimeStats,
  useUptimeStatus,
  useUptimeTimeline,
  type UptimeRange,
} from '@/hooks/use-uptime';
import { useActiveTasks } from '@/hooks/use-queries';
import { cn, formatUptime, relativeTime } from '@/lib/utils';

type RangePreset = '24h' | '7d' | '30d' | '90d' | '1y' | 'custom';

const RANGE_OPTIONS: { id: RangePreset; label: string; hours?: number }[] = [
  { id: '24h', label: '24H', hours: 24 },
  { id: '7d', label: '7D', hours: 24 * 7 },
  { id: '30d', label: '30D', hours: 24 * 30 },
  { id: '90d', label: '90D', hours: 24 * 90 },
  { id: '1y', label: '1Y', hours: 24 * 365 },
  { id: 'custom', label: 'Custom' },
];

const NETWORK_META: Record<
  UptimeNetworkState,
  { label: string; className: string; dot: string; icon: typeof Wifi }
> = {
  ok: {
    label: 'OK',
    className: 'text-success',
    dot: 'bg-success shadow-[0_0_8px_rgba(94,234,212,0.5)]',
    icon: Wifi,
  },
  down: {
    label: 'Down',
    className: 'text-danger',
    dot: 'bg-danger shadow-[0_0_8px_rgba(255,107,107,0.5)]',
    icon: WifiOff,
  },
  unknown: {
    label: 'Unknown',
    className: 'text-warning',
    dot: 'bg-warning',
    icon: AlertTriangle,
  },
};

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function toDateTimeLocal(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function percentLabel(value: number | null | undefined): string {
  return value === null || value === undefined ? 'N/A' : `${value.toFixed(value < 10 ? 2 : 1)}%`;
}

function durationLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '-';
  return formatUptime(ms / 1000);
}

function networkLabel(state: UptimeNetworkState): string {
  return NETWORK_META[state].label;
}

function MetricCard({
  label,
  value,
  sub,
  icon: Icon,
  tone = 'default',
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  icon: typeof Activity;
  tone?: 'default' | 'success' | 'danger' | 'warning';
}) {
  const toneClass =
    tone === 'success'
      ? 'text-success'
      : tone === 'danger'
        ? 'text-danger'
        : tone === 'warning'
          ? 'text-warning'
          : 'text-ink';
  return (
    <div className="rounded-md border border-line bg-panel/55 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[9px] uppercase tracking-[0.08em] text-subtle">{label}</span>
        <Icon className={cn('h-3.5 w-3.5', tone === 'default' ? 'text-subtle' : toneClass)} />
      </div>
      <div className={cn('mt-2 text-[18px] font-medium leading-none tracking-[-0.02em]', toneClass)}>
        {value}
      </div>
      {sub ? <div className="mt-1.5 text-[10px] leading-4 text-subtle">{sub}</div> : null}
    </div>
  );
}

function UptimeTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: { payload: UptimeTimelinePoint }[];
}) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div className="rounded-md border border-line-strong bg-[#0b0e12]/95 p-2.5 shadow-xl backdrop-blur">
      <div className="font-mono text-[9.5px] text-muted">
        {new Date(point.timestamp).toLocaleString()}
      </div>
      <div className="mt-2 space-y-1 text-[10px]">
        <div className="flex justify-between gap-6 text-subtle">
          <span>Server uptime</span>
          <span className="font-mono text-accent">{percentLabel(point.serverUptimePercent)}</span>
        </div>
        <div className="flex justify-between gap-6 text-subtle">
          <span>Network uptime</span>
          <span className="font-mono text-success">
            {percentLabel(point.networkUptimePercent)}
          </span>
        </div>
        <div className="flex justify-between gap-6 text-subtle">
          <span>Latency</span>
          <span className="font-mono text-muted">
            {point.latencyMs === null ? '-' : `${point.latencyMs} ms`}
          </span>
        </div>
        <div className="flex justify-between gap-6 text-subtle">
          <span>Checks</span>
          <span className="font-mono text-muted">{point.recordedChecks}</span>
        </div>
      </div>
    </div>
  );
}

function UptimeChart({ points }: { points: UptimeTimelinePoint[] }) {
  if (points.length === 0) {
    return (
      <div className="flex h-[280px] items-center justify-center text-[11px] text-subtle">
        No uptime samples in this range yet.
      </div>
    );
  }
  return (
    <div className="h-[280px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={points} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="uptimeServerFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ff5c8a" stopOpacity={0.3} />
              <stop offset="100%" stopColor="#ff5c8a" stopOpacity={0.02} />
            </linearGradient>
            <linearGradient id="uptimeNetworkFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#5eead4" stopOpacity={0.16} />
              <stop offset="100%" stopColor="#5eead4" stopOpacity={0.01} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="#ffffff0a" vertical={false} />
          <XAxis
            dataKey="timestamp"
            tickFormatter={(value: string) =>
              new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            }
            tick={{ fill: '#6f7680', fontSize: 9 }}
            axisLine={false}
            tickLine={false}
            minTickGap={36}
          />
          <YAxis
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            tickFormatter={(value: number) => `${value}%`}
            tick={{ fill: '#6f7680', fontSize: 9 }}
            axisLine={false}
            tickLine={false}
            width={44}
          />
          <Tooltip content={<UptimeTooltip />} cursor={{ stroke: '#ffffff18' }} />
          <Area
            type="monotone"
            dataKey="serverUptimePercent"
            name="Server uptime"
            stroke="#ff5c8a"
            strokeWidth={1.6}
            fill="url(#uptimeServerFill)"
            connectNulls={false}
            dot={false}
            activeDot={{ r: 3, fill: '#ff5c8a' }}
          />
          <Line
            type="monotone"
            dataKey="networkUptimePercent"
            name="Network uptime"
            stroke="#5eead4"
            strokeWidth={1.4}
            fill="url(#uptimeNetworkFill)"
            connectNulls={false}
            dot={false}
            activeDot={{ r: 3, fill: '#5eead4' }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function SectionTitle({
  icon: Icon,
  title,
  description,
}: {
  icon: typeof Activity;
  title: string;
  description?: string;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <div className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-[5px] border border-line bg-white/[0.02]">
        <Icon className="h-3.5 w-3.5 text-subtle" />
      </div>
      <div>
        <div className="text-[12px] font-medium text-ink">{title}</div>
        {description ? <div className="mt-0.5 text-[10px] text-subtle">{description}</div> : null}
      </div>
    </div>
  );
}

export function UptimePage() {
  const status = useUptimeStatus();
  const activeTasks = useActiveTasks();
  const runCheck = useRunUptimeCheck();
  const checkBusy = runCheck.isPending || Boolean(activeTasks.data?.system.uptimeCheckRunning);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [preset, setPreset] = React.useState<RangePreset>('24h');
  const [refreshNonce, setRefreshNonce] = React.useState(0);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const now = new Date();
  const [customFrom, setCustomFrom] = React.useState(
    toDateTimeLocal(new Date(now.getTime() - 24 * 60 * 60 * 1000)),
  );
  const [customTo, setCustomTo] = React.useState(toDateTimeLocal(now));
  const [appliedCustom, setAppliedCustom] = React.useState({
    from: new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(),
    to: now.toISOString(),
  });

  const range = React.useMemo<UptimeRange>(() => {
    const option = RANGE_OPTIONS.find((entry) => entry.id === preset);
    if (preset === 'custom') return appliedCustom;
    const to = new Date();
    const from = new Date(to.getTime() - (option?.hours ?? 24) * 60 * 60 * 1000);
    return { from: from.toISOString(), to: to.toISOString() };
  }, [preset, appliedCustom, refreshNonce]);

  const stats = useUptimeStats(range);
  const timeline = useUptimeTimeline(range);
  const settings = status.data?.settings;
  const current = status.data?.current;

  const selectPreset = (next: RangePreset) => {
    setPreset(next);
  };

  const applyCustomRange = () => {
    const from = new Date(customFrom);
    const to = new Date(customTo);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) return;
    setAppliedCustom({ from: from.toISOString(), to: to.toISOString() });
    setPreset('custom');
  };

  const refresh = () => {
    setRefreshNonce((value) => value + 1);
    void status.refetch();
    void stats.refetch();
    void timeline.refetch();
  };

  const networkState = current?.network ?? 'unknown';
  const networkMeta = NETWORK_META[networkState];
  const endpointMissing = settings?.endpoint.trim() === '';
  const statsValue = stats.data;

  return (
    <div className="animate-fade-in">
      <PageHeader
        eyebrow="Reliability"
        title="Uptime"
        description="Availability history for this server and its network path."
        actions={
          <>
            <Button
              variant="ghost"
              size="icon"
              onClick={refresh}
              title="Refresh uptime data"
              aria-label="Refresh uptime data"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', status.isFetching && 'animate-spin')} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSettingsOpen(true)}
              title="Uptime settings"
              aria-label="Uptime settings"
              disabled={!settings}
            >
              <Settings2 className="h-3.5 w-3.5" />
            </Button>
            <Button variant="outline" size="sm" onClick={() => setHistoryOpen(true)}>
              <Clock3 className="h-3 w-3" />
              History
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => runCheck.mutate()}
              disabled={checkBusy}
            >
              {checkBusy ? (
                <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
              ) : (
                <Play className="h-3 w-3" />
              )}
              {checkBusy ? 'Checking…' : 'Check now'}
            </Button>
          </>
        }
      />

      {status.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <Skeleton key={index} className="h-[102px]" />
          ))}
        </div>
      ) : status.isError ? (
        <div className="rounded-lg border border-danger/25 bg-danger/[0.04]">
          <EmptyState
            icon={AlertTriangle}
            title="Could not load uptime status"
            description={status.error instanceof Error ? status.error.message : 'Unknown error'}
          />
        </div>
      ) : (
        <>
          {!settings?.enabled ? (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/25 bg-warning/[0.05] px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-[11px] text-warning">
                <AlertTriangle className="h-3.5 w-3.5" />
                Uptime monitoring is paused.
              </div>
              <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
                Resume monitoring
              </Button>
            </div>
          ) : endpointMissing ? (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-warning/25 bg-warning/[0.05] px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-[11px] text-warning">
                <AlertTriangle className="h-3.5 w-3.5" />
                No ping endpoint is configured. Server uptime is still recorded; network checks
                stay unknown.
              </div>
              <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
                Configure endpoint
              </Button>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
            <MetricCard
              label="Server"
              value={current?.server === 'up' ? 'UP' : 'UNKNOWN'}
              sub={
                current?.server === 'up'
                  ? `Last check ${relativeTime(current.lastCheckAt)}`
                  : 'Waiting for a recent check'
              }
              icon={Server}
              tone={current?.server === 'up' ? 'success' : 'warning'}
            />
            <MetricCard
              label="Network"
              value={networkLabel(networkState)}
              sub={
                networkState === 'ok'
                  ? `Reachable in ${current?.lastCheck?.responseTimeMs ?? '-'} ms`
                  : networkState === 'down'
                    ? current?.lastCheck?.error ?? 'Endpoint unreachable'
                    : endpointMissing
                      ? 'Set a ping endpoint'
                      : 'No network check yet'
              }
              icon={networkMeta.icon}
              tone={networkState === 'ok' ? 'success' : networkState === 'down' ? 'danger' : 'warning'}
            />
            <MetricCard
              label="Server uptime"
              value={percentLabel(statsValue?.uptime.serverUptimePercent)}
              sub={`${durationLabel(statsValue?.uptime.serverUpMs)} measured · ${durationLabel(
                statsValue?.uptime.serverUnknownMs,
              )} unknown`}
              icon={ShieldCheck}
              tone="success"
            />
            <MetricCard
              label="Network uptime"
              value={percentLabel(statsValue?.uptime.networkUptimePercent)}
              sub={`${statsValue?.counts.networkDown ?? 0} failed of ${
                (statsValue?.counts.networkOk ?? 0) + (statsValue?.counts.networkDown ?? 0)
              } network checks`}
              icon={Activity}
              tone={
                !statsValue?.uptime.networkUptimePercent
                  ? 'default'
                  : statsValue.uptime.networkUptimePercent < 95
                    ? 'danger'
                    : 'success'
              }
            />
            <MetricCard
              label="Longest continuous"
              value={durationLabel(statsValue?.uptime.longestContinuousServerMs)}
              sub="Server uptime streak in range"
              icon={TimerReset}
            />
            <MetricCard
              label="Average latency"
              value={
                statsValue?.network.averageResponseTimeMs === null ||
                statsValue?.network.averageResponseTimeMs === undefined
                  ? '-'
                  : `${Math.round(statsValue.network.averageResponseTimeMs)} ms`
              }
              sub={`p95 ${statsValue?.network.p95ResponseTimeMs ?? '-'} ms`}
              icon={Gauge}
            />
            <MetricCard
              label="Last check"
              value={relativeTime(current?.lastCheckAt)}
              sub={`Next ${relativeTime(current?.nextCheckAt)} · ${settings?.intervalSeconds ?? 60}s interval`}
              icon={Clock3}
            />
            <MetricCard
              label="Checks recorded"
              value={(current?.totalChecks ?? 0).toLocaleString()}
              sub={`${statsValue?.counts.missingChecks ?? 0} missing intervals in range`}
              icon={HeartPulse}
            />
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-line bg-panel/40 px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-1">
              {RANGE_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => selectPreset(option.id)}
                  className={cn(
                    'rounded-[4px] px-2.5 py-1 font-mono text-[9.5px] uppercase tracking-[0.05em] transition-colors',
                    preset === option.id
                      ? 'bg-white/[0.07] text-ink'
                      : 'text-subtle hover:bg-white/[0.03] hover:text-muted',
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {preset === 'custom' ? (
                <>
                  <Input
                    type="datetime-local"
                    value={customFrom}
                    onChange={(event) => setCustomFrom(event.target.value)}
                    className="h-8 w-[190px] text-[11px]"
                    aria-label="Uptime range start"
                  />
                  <span className="text-[9px] text-subtle">to</span>
                  <Input
                    type="datetime-local"
                    value={customTo}
                    onChange={(event) => setCustomTo(event.target.value)}
                    className="h-8 w-[190px] text-[11px]"
                    aria-label="Uptime range end"
                  />
                  <Button size="sm" variant="secondary" onClick={applyCustomRange}>
                    Apply
                  </Button>
                </>
              ) : null}
              <span className="font-mono text-[9px] text-subtle">
                {new Date(range.from).toLocaleString()} to {new Date(range.to).toLocaleString()}
              </span>
            </div>
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(320px,1fr)]">
            <div className="rounded-lg border border-line bg-panel/50">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line/70 px-4 py-3">
                <SectionTitle
                  icon={Activity}
                  title="Uptime timeline"
                  description="Server coverage and network availability in the selected range"
                />
                <div className="flex items-center gap-3 font-mono text-[9px] text-subtle">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-1.5 w-3 rounded-[1px] bg-accent" /> server
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-1.5 w-3 rounded-[1px] bg-success" /> network
                  </span>
                </div>
              </div>
              <div className="px-2 pb-2 pt-3">
                {timeline.isPending ? (
                  <Skeleton className="mx-2 h-[280px]" />
                ) : (
                  <UptimeChart points={timeline.data?.points ?? []} />
                )}
              </div>
            </div>

            <div className="rounded-lg border border-line bg-panel/50">
              <div className="border-b border-line/70 px-4 py-3">
                <SectionTitle
                  icon={Gauge}
                  title="Range detail"
                  description="Weighted by each check's recorded interval"
                />
              </div>
              <div className="divide-y divide-line/50">
                <DetailRow label="Recorded checks" value={(statsValue?.counts.recordedChecks ?? 0).toLocaleString()} />
                <DetailRow label="Missing intervals" value={(statsValue?.counts.missingChecks ?? 0).toLocaleString()} />
                <DetailRow label="Network failures" value={(statsValue?.counts.networkFailures ?? 0).toLocaleString()} />
                <DetailRow
                  label="Longest network outage"
                  value={durationLabel(statsValue?.network.longestOutageMs)}
                />
                <DetailRow
                  label="Latency min / max"
                  value={`${statsValue?.network.minResponseTimeMs ?? '-'} / ${
                    statsValue?.network.maxResponseTimeMs ?? '-'
                  } ms`}
                />
                <DetailRow
                  label="Unknown network checks"
                  value={(statsValue?.counts.networkUnknown ?? 0).toLocaleString()}
                />
              </div>
              <div className="border-t border-line/70 px-4 py-3">
                <div className="text-[10px] leading-5 text-subtle">
                  Gaps are time periods where no check ran. A running check counts as server uptime
                  even when the network is down, keeping server and network availability separate.
                </div>
              </div>
            </div>
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-line bg-panel/50">
              <div className="border-b border-line/70 px-4 py-3">
                <SectionTitle
                  icon={AlertTriangle}
                  title="Network incidents"
                  description="Grouped consecutive failed checks"
                />
              </div>
              {statsValue && statsValue.incidents.length > 0 ? (
                <div className="divide-y divide-line/50">
                  {statsValue.incidents.slice(0, 6).map((incident) => (
                    <div key={`${incident.start}-${incident.end}`} className="px-4 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-mono text-[10px] text-muted">
                          {new Date(incident.start).toLocaleString()}
                        </span>
                        <span className="font-mono text-[9px] text-danger">
                          {durationLabel(incident.durationMs)}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[9.5px] text-subtle">
                        <span>{incident.checks} failed checks</span>
                        <span>ended {relativeTime(incident.end)}</span>
                      </div>
                      {incident.error ? (
                        <div className="mt-1 truncate font-mono text-[9px] text-danger/75">
                          {incident.error}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="px-4 py-8 text-center text-[11px] text-subtle">
                  No network failures in this range.
                </div>
              )}
            </div>

            <div className="rounded-lg border border-line bg-panel/50">
              <div className="border-b border-line/70 px-4 py-3">
                <SectionTitle
                  icon={Clock3}
                  title="Unobserved gaps"
                  description="No check ran; server state is unknown, not assumed down"
                />
              </div>
              {statsValue && statsValue.gaps.length > 0 ? (
                <div className="divide-y divide-line/50">
                  {statsValue.gaps.slice(0, 6).map((gap) => (
                    <div key={`${gap.start}-${gap.end}`} className="px-4 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-mono text-[10px] text-muted">
                          {new Date(gap.start).toLocaleString()}
                        </span>
                        <span className="font-mono text-[9px] text-warning">
                          {durationLabel(gap.durationMs)}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[9.5px] text-subtle">
                        <span>ended {relativeTime(gap.end)}</span>
                        <span>{gap.missingChecks} expected checks missed</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="px-4 py-8 text-center text-[11px] text-subtle">
                  No unobserved gaps in this range.
                </div>
              )}
            </div>
          </div>

          <div className="mt-4 rounded-lg border border-line bg-panel/50">
            <div className="border-b border-line/70 px-4 py-3">
              <SectionTitle
                icon={TimerReset}
                title="Interval history"
                description="Older checks keep their original duration when the interval changes"
              />
            </div>
            <div className="px-4 py-3">
              <div className="flex flex-wrap gap-2">
                {(statsValue?.intervalSegments ?? []).map((segment) => (
                  <div
                    key={`${segment.intervalSeconds}-${segment.from}-${segment.to}`}
                    className="rounded-[4px] border border-line bg-white/[0.02] px-2.5 py-1.5 font-mono text-[9px] text-subtle"
                  >
                    <span className="text-muted">{segment.intervalSeconds}s</span>
                    <span className="mx-1.5 text-line-strong">/</span>
                    {segment.checks} checks
                    <span className="mx-1.5 text-line-strong">/</span>
                    {relativeTime(segment.to)}
                  </div>
                ))}
                {!statsValue?.intervalSegments.length ? (
                  <span className="text-[10px] text-subtle">No interval data in range.</span>
                ) : null}
              </div>
              <p className="mt-2 text-[10px] leading-5 text-subtle">
                Each sample stores the interval that was active when it ran. Changing the interval
                only affects new checks; uptime percentages, gaps, and incidents automatically use
                the correct historical weight.
              </p>
            </div>
          </div>

        </>
      )}

      <UptimeSettingsDialog
        settings={settings}
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
      />
      <UptimeHistoryDialog open={historyOpen} onOpenChange={setHistoryOpen} range={range} />
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5">
      <span className="text-[10px] text-subtle">{label}</span>
      <span className="font-mono text-[10px] text-muted">{value}</span>
    </div>
  );
}
