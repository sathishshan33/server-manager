import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  ActiveTasksSnapshot,
  DeploymentDto,
  LogEntry,
  OverviewResponse,
  ProjectDto,
  WsClientMessage,
  WsServerMessage,
} from '@server-manager/shared';

export interface DeploymentLogStreamEvent {
  projectId: string;
  deploymentId: string;
  stream: 'stdout' | 'stderr' | 'system';
  message: string;
  timestamp: string;
}

type LogListener = (entry: LogEntry) => void;
type DeploymentLogListener = (event: DeploymentLogStreamEvent) => void;

interface RealtimeContextValue {
  connectionState: 'connecting' | 'online' | 'offline';
  subscribeLogs: (projectId: string, listener: LogListener) => () => void;
  subscribeDeploymentLogs: (
    projectId: string,
    listener: DeploymentLogListener,
  ) => () => void;
}

const RealtimeContext = React.createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({
  children,
  enabled,
}: {
  children: React.ReactNode;
  enabled: boolean;
}) {
  const queryClient = useQueryClient();
  const [connectionState, setConnectionState] = React.useState<
    'connecting' | 'online' | 'offline'
  >('connecting');

  const socketRef = React.useRef<WebSocket | null>(null);
  const logListenersRef = React.useRef(new Map<string, Set<LogListener>>());
  const deploymentListenersRef = React.useRef(new Map<string, Set<DeploymentLogListener>>());
  const subscriptionCountsRef = React.useRef(new Map<string, number>());
  const reconnectAttemptRef = React.useRef(0);
  const retryTimerRef = React.useRef<number | null>(null);
  const stoppedRef = React.useRef(false);
  const prevTasksRef = React.useRef<ActiveTasksSnapshot | null>(null);

  const send = React.useCallback((message: WsClientMessage) => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }, []);

  const acquire = React.useCallback(
    (projectId: string) => {
      const counts = subscriptionCountsRef.current;
      const next = (counts.get(projectId) ?? 0) + 1;
      counts.set(projectId, next);
      if (next === 1) send({ type: 'subscribe_logs', projectId });
    },
    [send],
  );

  const release = React.useCallback(
    (projectId: string) => {
      const counts = subscriptionCountsRef.current;
      const next = Math.max(0, (counts.get(projectId) ?? 0) - 1);
      if (next === 0) {
        counts.delete(projectId);
        send({ type: 'unsubscribe_logs', projectId });
      } else {
        counts.set(projectId, next);
      }
    },
    [send],
  );

  const subscribeLogs = React.useCallback(
    (projectId: string, listener: LogListener) => {
      const map = logListenersRef.current;
      const set = map.get(projectId) ?? new Set<LogListener>();
      if (!map.has(projectId)) map.set(projectId, set);
      set.add(listener);
      acquire(projectId);
      return () => {
        set.delete(listener);
        if (set.size === 0) map.delete(projectId);
        release(projectId);
      };
    },
    [acquire, release],
  );

  const subscribeDeploymentLogs = React.useCallback(
    (projectId: string, listener: DeploymentLogListener) => {
      const map = deploymentListenersRef.current;
      const set = map.get(projectId) ?? new Set<DeploymentLogListener>();
      if (!map.has(projectId)) map.set(projectId, set);
      set.add(listener);
      acquire(projectId);
      return () => {
        set.delete(listener);
        if (set.size === 0) map.delete(projectId);
        release(projectId);
      };
    },
    [acquire, release],
  );

  React.useEffect(() => {
    if (!enabled) {
      stoppedRef.current = true;
      setConnectionState('offline');
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      socketRef.current?.close();
      socketRef.current = null;
      return;
    }

    stoppedRef.current = false;
    let pingTimer: number | null = null;

    const handleMessage = (event: MessageEvent<string>) => {
      let message: WsServerMessage;
      try {
        message = JSON.parse(event.data) as WsServerMessage;
      } catch {
        return;
      }

      switch (message.type) {
        case 'overview': {
          const overview = message.data as OverviewResponse;
          queryClient.setQueryData(['overview'], overview);
          queryClient.setQueryData(['projects'], overview.projects);
          for (const project of overview.projects) {
            if (queryClient.getQueryData(['project', project.id])) {
              queryClient.setQueryData(['project', project.id], project);
            }
          }
          break;
        }
        case 'project': {
          const project = message.data as ProjectDto;
          queryClient.setQueryData<ProjectDto[]>(['projects'], (current) => {
            if (!current) return current;
            const exists = current.some((entry) => entry.id === project.id);
            return exists
              ? current.map((entry) => (entry.id === project.id ? project : entry))
              : [...current, project];
          });
          queryClient.setQueryData(['project', project.id], project);
          break;
        }
        case 'project_removed': {
          queryClient.setQueryData<ProjectDto[]>(['projects'], (current) =>
            current ? current.filter((entry) => entry.id !== message.data.projectId) : current,
          );
          queryClient.removeQueries({ queryKey: ['project', message.data.projectId] });
          void queryClient.invalidateQueries({ queryKey: ['overview'] });
          break;
        }
        case 'log': {
          const listeners = logListenersRef.current.get(message.data.projectId);
          if (listeners) for (const listener of listeners) listener(message.data);
          break;
        }
        case 'deployment_log': {
          const listeners = deploymentListenersRef.current.get(message.data.projectId);
          if (listeners) for (const listener of listeners) listener(message.data);
          break;
        }
        case 'deployment': {
          const deployment = message.data as DeploymentDto;
          void queryClient.invalidateQueries({ queryKey: ['deployments'] });
          void queryClient.invalidateQueries({
            queryKey: ['project-deployments', deployment.projectId],
          });
          void queryClient.invalidateQueries({
            queryKey: ['deployment-detail', deployment.id],
          });
          break;
        }
        case 'tasks': {
          const nextTasks = message.data as ActiveTasksSnapshot;
          const prevTasks = prevTasksRef.current;
          prevTasksRef.current = nextTasks;
          queryClient.setQueryData(['active-tasks'], nextTasks);

          if (prevTasks) {
            const nextDeployIds = new Set(nextTasks.deployments.map((d) => d.deploymentId));
            for (const oldDeploy of prevTasks.deployments) {
              if (!nextDeployIds.has(oldDeploy.deploymentId)) {
                void queryClient.invalidateQueries({ queryKey: ['overview'] });
                void queryClient.invalidateQueries({ queryKey: ['projects'] });
                void queryClient.invalidateQueries({ queryKey: ['project', oldDeploy.projectId] });
                void queryClient.invalidateQueries({ queryKey: ['deployments'] });
                void queryClient.invalidateQueries({
                  queryKey: ['project-deployments', oldDeploy.projectId],
                });
                void queryClient.invalidateQueries({
                  queryKey: ['deployment-detail', oldDeploy.deploymentId],
                });
              }
            }

            const nextGroupIds = new Set(nextTasks.groupActions.map((g) => g.groupId));
            if (prevTasks.groupActions.some((g) => !nextGroupIds.has(g.groupId))) {
              void queryClient.invalidateQueries({ queryKey: ['projects'] });
              void queryClient.invalidateQueries({ queryKey: ['overview'] });
            }

            if (prevTasks.system.uptimeCheckRunning && !nextTasks.system.uptimeCheckRunning) {
              void queryClient.invalidateQueries({ queryKey: ['uptime'] });
            }
            if (prevTasks.system.maintenanceRunning && !nextTasks.system.maintenanceRunning) {
              void queryClient.invalidateQueries({ queryKey: ['uptime'] });
            }
            if (prevTasks.system.tunnelSyncRunning && !nextTasks.system.tunnelSyncRunning) {
              void queryClient.invalidateQueries({ queryKey: ['tunnels', 'status'] });
            }
          }
          break;
        }
        case 'notification': {
          const options = { description: message.data.message };
          if (message.data.level === 'error') toast.error('Manager notice', options);
          else if (message.data.level === 'warn') toast.warning('Manager notice', options);
          else toast.info('Manager notice', options);
          break;
        }
        default:
          break;
      }
    };

    const connect = () => {
      if (stoppedRef.current) return;
      setConnectionState('connecting');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${protocol}//${window.location.host}/api/ws`);
      socketRef.current = socket;

      socket.onopen = () => {
        reconnectAttemptRef.current = 0;
        setConnectionState('online');
        for (const projectId of subscriptionCountsRef.current.keys()) {
          socket.send(JSON.stringify({ type: 'subscribe_logs', projectId } satisfies WsClientMessage));
        }
        if (pingTimer) window.clearInterval(pingTimer);
        pingTimer = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping' }));
        }, 25_000);
      };

      socket.onmessage = handleMessage;
      socket.onerror = () => {
        setConnectionState('offline');
      };
      socket.onclose = (event) => {
        setConnectionState('offline');
        socketRef.current = null;
        if (pingTimer) window.clearInterval(pingTimer);
        if (stoppedRef.current || event.code === 1008) return;
        reconnectAttemptRef.current += 1;
        const delay = Math.min(15_000, 1_000 * 2 ** Math.min(4, reconnectAttemptRef.current - 1));
        retryTimerRef.current = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      stoppedRef.current = true;
      if (retryTimerRef.current) window.clearTimeout(retryTimerRef.current);
      if (pingTimer) window.clearInterval(pingTimer);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [enabled, queryClient]);

  const value = React.useMemo<RealtimeContextValue>(
    () => ({ connectionState, subscribeLogs, subscribeDeploymentLogs }),
    [connectionState, subscribeLogs, subscribeDeploymentLogs],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  const context = React.useContext(RealtimeContext);
  if (!context) throw new Error('useRealtime must be used inside RealtimeProvider');
  return context;
}
