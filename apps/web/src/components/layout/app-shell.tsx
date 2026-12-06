import * as React from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  Activity,
  Boxes,
  ChevronRight,
  Gauge,
  HeartPulse,
  LayoutDashboard,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Rocket,
  ScrollText,
  Settings2,
  X,
} from 'lucide-react';
import { Brand } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { useOverview } from '@/hooks/use-queries';
import { useRealtime } from '@/hooks/use-realtime';
import { cn, formatUptime } from '@/lib/utils';

const SIDEBAR_STORAGE_KEY = 'server-manager:sidebar-collapsed';

function readSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/uptime', label: 'Uptime', icon: HeartPulse, end: false },
  { to: '/system', label: 'System Monitor', icon: Gauge, end: false },
  { to: '/projects', label: 'Projects', icon: Boxes, end: false },
  { to: '/deployments', label: 'Deployments', icon: Rocket, end: false },
  { to: '/logs', label: 'Logs', icon: ScrollText, end: false },
  { to: '/settings', label: 'Settings', icon: Settings2, end: false },
] as const;

const TITLES: Array<{ match: RegExp; label: string }> = [
  { match: /^\/projects\/[^/]+/, label: 'Project' },
  { match: /^\/projects/, label: 'Projects' },
  { match: /^\/uptime/, label: 'Uptime' },
  { match: /^\/system/, label: 'System Monitor' },
  { match: /^\/deployments/, label: 'Deployments' },
  { match: /^\/logs/, label: 'Logs' },
  { match: /^\/settings/, label: 'Settings' },
  { match: /^\/$/, label: 'Overview' },
];

function SidebarContent({
  onNavigate,
  collapsed = false,
}: {
  onNavigate?: () => void;
  collapsed?: boolean;
}) {
  const overview = useOverview();
  const { connectionState } = useRealtime();

  const running = overview.data?.stats.runningProjects ?? 0;
  const total = overview.data?.stats.totalProjects ?? 0;

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <div
        className={cn(
          'relative z-10 flex h-[52px] items-center border-b border-line/70',
          collapsed ? 'justify-center px-2' : 'px-5',
        )}
      >
        <Brand compact={collapsed} />
      </div>

      <div
        className={cn(
          'relative z-10 flex-1 overflow-y-auto py-5',
          collapsed ? 'px-2' : 'px-3',
        )}
      >
        {!collapsed ? (
          <div className="mb-2 px-2 font-mono text-[9.5px] uppercase tracking-[0.16em] text-subtle/80">
            Workspace
          </div>
        ) : null}
        <nav className="space-y-0.5">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={onNavigate}
              title={collapsed ? item.label : undefined}
              className={({ isActive }) =>
                cn(
                  'group flex h-9 items-center rounded-md text-[12.5px] font-medium transition-colors',
                  collapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5',
                  isActive
                    ? 'bg-white/[0.055] text-ink shadow-[inset_0_1px_0_rgba(255,255,255,0.035)]'
                    : 'text-subtle hover:bg-white/[0.03] hover:text-muted',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <item.icon
                    className={cn(
                      'h-[15px] w-[15px] shrink-0 transition-colors',
                      isActive ? 'text-accent' : 'text-subtle group-hover:text-muted',
                    )}
                    strokeWidth={1.8}
                  />
                  {collapsed ? (
                    <span className="sr-only">{item.label}</span>
                  ) : (
                    <span className="flex-1">{item.label}</span>
                  )}
                  {!collapsed && isActive ? (
                    <span className="h-1 w-1 rounded-full bg-accent/80" />
                  ) : null}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        {!collapsed ? (
          <>
            <div className="mt-7 mb-2 px-2 font-mono text-[9.5px] uppercase tracking-[0.16em] text-subtle/80">
              Runtime
            </div>
            <div className="rounded-lg border border-line bg-[#0a0c0f] p-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      'relative flex h-1.5 w-1.5',
                      connectionState === 'online' ? 'text-success' : 'text-warning',
                    )}
                  >
                    {connectionState === 'online' ? (
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-50" />
                    ) : null}
                    <span
                      className={cn(
                        'relative inline-flex h-1.5 w-1.5 rounded-full',
                        connectionState === 'online' ? 'bg-success' : 'bg-warning',
                      )}
                    />
                  </span>
                  <span className="text-[11px] font-medium text-muted">
                    {connectionState === 'online'
                      ? 'Daemon online'
                      : connectionState === 'connecting'
                        ? 'Connecting…'
                        : 'Reconnecting…'}
                  </span>
                </div>
                <Activity className="h-3 w-3 text-subtle" />
              </div>
              <div className="mt-2.5 flex items-baseline gap-1.5">
                <span className="stat-value text-lg font-semibold text-ink">{running}</span>
                <span className="text-[10.5px] text-subtle">of {total} running</span>
              </div>
              <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/[0.05]">
                <div
                  className="h-full rounded-full bg-success/80 transition-all duration-500"
                  style={{ width: total > 0 ? `${(running / total) * 100}%` : '0%' }}
                />
              </div>
              {overview.data ? (
                <div className="mt-2.5 flex items-center justify-between border-t border-line/70 pt-2 font-mono text-[9.5px] text-subtle">
                  <span>UP {formatUptime(overview.data.stats.daemonUptimeSeconds)}</span>
                  <span>PID {overview.data.daemon.pid}</span>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      {!collapsed ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 z-0 h-[280px] overflow-hidden"
        >
          <img
            src="/jinx-sidebar-2.webp"
            alt=""
            className="absolute -right-[30px] bottom-0 w-[220px] max-w-none select-none opacity-[0.65] mix-blend-screen"
          />
        </div>
      ) : null}
    </div>
  );
}

export function AppShell() {
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(readSidebarCollapsed);
  const location = useLocation();
  const { connectionState } = useRealtime();

  React.useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  React.useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(sidebarCollapsed));
    } catch {
      // Storage can be unavailable; the toggle still works for this session.
    }
  }, [sidebarCollapsed]);

  const title = TITLES.find((entry) => entry.match.test(location.pathname))?.label ?? 'Server-manager';

  return (
    <div className="min-h-screen bg-canvas">
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-40 hidden border-r border-line/80 bg-[#07080a] transition-all duration-200 lg:block',
          sidebarCollapsed ? 'w-[64px]' : 'w-[236px]',
        )}
      >
        <SidebarContent collapsed={sidebarCollapsed} />
        <button
          type="button"
          onClick={() => setSidebarCollapsed((current) => !current)}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="absolute -right-3 top-[14px] z-50 grid h-6 w-6 place-items-center rounded-full border border-line-strong bg-[#0b0d10] text-subtle shadow-[0_2px_12px_rgba(0,0,0,0.5)] transition-colors hover:border-accent/40 hover:text-ink"
        >
          {sidebarCollapsed ? (
            <PanelLeftOpen className="h-3 w-3" />
          ) : (
            <PanelLeftClose className="h-3 w-3" />
          )}
        </button>
      </aside>

      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            className="absolute inset-0 bg-black/70 backdrop-blur-[2px]"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="absolute inset-y-0 left-0 w-[270px] border-r border-line bg-[#07080a] shadow-2xl animate-rise">
            <button
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-4 z-10 rounded-md p-1.5 text-subtle hover:bg-white/5 hover:text-ink"
              aria-label="Close navigation"
            >
              <X className="h-4 w-4" />
            </button>
            <SidebarContent onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      ) : null}

      <div
        className={cn(
          'transition-all duration-200',
          sidebarCollapsed ? 'lg:pl-[64px]' : 'lg:pl-[236px]',
        )}
      >
        <header className="sticky top-0 z-30 flex h-[52px] items-center justify-between border-b border-line/80 bg-canvas/85 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
          <div className="flex items-center gap-2.5">
            <Button
              variant="ghost"
              size="icon-sm"
              className="lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </Button>
            <div className="flex items-center gap-1.5 text-[11px] text-subtle">
              <span className="hidden sm:inline">Server-manager</span>
              <ChevronRight className="hidden h-3 w-3 sm:inline" />
              <span className="text-muted">{title}</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-1.5 rounded-[4px] border border-line bg-white/[0.02] px-2.5 py-1 sm:flex">
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  connectionState === 'online' ? 'bg-success' : 'bg-warning',
                )}
              />
              <span className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-subtle">
                {connectionState === 'online' ? 'Live' : 'Sync'}
              </span>
            </div>
          </div>
        </header>

        <main className="mx-auto min-h-[calc(100vh-52px)] w-full max-w-[1560px] px-4 py-6 sm:px-6 sm:py-7 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
