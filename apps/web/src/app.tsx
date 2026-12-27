import * as React from 'react';
import {
  BrowserRouter,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
} from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { Loader2 } from 'lucide-react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Brand } from '@/components/brand';
import { AppShell } from '@/components/layout/app-shell';
import { AuthProvider, useAuth } from '@/hooks/use-auth';
import { RealtimeProvider } from '@/hooks/use-realtime';
import { LoginPage } from '@/pages/login-page';
import { Button } from '@/components/ui/button';

const OverviewPage = React.lazy(() =>
  import('@/pages/overview-page').then((m) => ({ default: m.OverviewPage })),
);
const ProjectsPage = React.lazy(() =>
  import('@/pages/projects-page').then((m) => ({ default: m.ProjectsPage })),
);
const ProjectDetailPage = React.lazy(() =>
  import('@/pages/project-detail-page').then((m) => ({ default: m.ProjectDetailPage })),
);
const SettingsPage = React.lazy(() =>
  import('@/pages/settings-page').then((m) => ({ default: m.SettingsPage })),
);
const UptimePage = React.lazy(() =>
  import('@/pages/uptime-page').then((m) => ({ default: m.UptimePage })),
);
const SystemMonitorPage = React.lazy(() =>
  import('@/pages/system-monitor-page').then((m) => ({ default: m.SystemMonitorPage })),
);
const FirewallPage = React.lazy(() =>
  import('@/pages/firewall-page').then((m) => ({ default: m.FirewallPage })),
);
const TunnelsPage = React.lazy(() =>
  import('@/pages/tunnels-page').then((m) => ({ default: m.TunnelsPage })),
);

function RouteFallback() {
  return (
    <div className="flex min-h-[240px] items-center justify-center">
      <Loader2 className="h-4 w-4 animate-spin text-subtle" />
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
      staleTime: 10_000,
    },
    mutations: {
      retry: 0,
    },
  },
});

function ProtectedShell() {
  const { user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas">
        <div className="flex flex-col items-center gap-4">
          <Brand />
          <div className="flex items-center gap-2 font-mono text-[9.5px] uppercase tracking-[0.12em] text-subtle">
            <Loader2 className="h-3 w-3 animate-spin" />
            Connecting to daemon
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }

  return (
    <RealtimeProvider enabled>
      <Outlet />
    </RealtimeProvider>
  );
}

function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-6 text-center">
      <Brand />
      <div className="mt-8 font-mono text-[11px] text-subtle">HTTP 404</div>
      <h1 className="mt-2 text-2xl font-semibold tracking-[-0.03em] text-ink">Page not found</h1>
      <p className="mt-2 max-w-sm text-[12px] leading-5 text-subtle">
        The page you&apos;re looking for doesn&apos;t exist in Server-manager.
      </p>
      <Button className="mt-6" asChild>
        <a href="/">Back to overview</a>
      </Button>
    </div>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <TooltipProvider delayDuration={250}>
            <React.Suspense fallback={<RouteFallback />}>
              <Routes>
                <Route path="/login" element={<LoginPage />} />
                <Route element={<ProtectedShell />}>
                  <Route element={<AppShell />}>
                    <Route index element={<OverviewPage />} />
                    <Route path="uptime" element={<UptimePage />} />
                    <Route path="system" element={<SystemMonitorPage />} />
                    <Route path="firewall" element={<FirewallPage />} />
                    <Route path="tunnels" element={<TunnelsPage />} />
                    <Route path="projects" element={<ProjectsPage />} />
                    <Route path="projects/:id" element={<ProjectDetailPage />} />
                    <Route
                      path="deployments"
                      element={<Navigate to="/projects?tab=deployments" replace />}
                    />
                    <Route
                      path="logs"
                      element={<Navigate to="/projects?tab=logs" replace />}
                    />
                    <Route path="settings" element={<SettingsPage />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Route>
                </Route>
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            </React.Suspense>
            <Toaster
              theme="dark"
              position="bottom-right"
              closeButton
              toastOptions={{
                style: {
                  background: '#111419',
                  border: '1px solid #2b2f38',
                  color: '#f2f3f5',
                  fontSize: '12px',
                  borderRadius: '8px',
                },
              }}
            />
          </TooltipProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
