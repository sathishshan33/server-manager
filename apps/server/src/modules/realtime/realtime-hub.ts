import type { WebSocket } from 'ws';
import type {
  ActiveTasksSnapshot,
  DaemonInfo,
  LogEntry,
  OverviewResponse,
  ProjectDto,
  WsServerMessage,
} from '@server-manager/shared';
import { events } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';

const MAX_WS_CLIENTS = 32;
const PROJECT_PUSH_DEBOUNCE_MS = 120;

interface ClientState {
  socket: WebSocket;
  sessionId: string | null;
  subscriptions: Set<string>;
  alive: boolean;
}

export class RealtimeHub {
  private clients = new Map<WebSocket, ClientState>();
  private heartbeat: NodeJS.Timeout | null = null;
  private projectPushTimers = new Map<string, NodeJS.Timeout>();
  private projectResolver: ((projectId: string) => Promise<ProjectDto | null>) | null = null;
  private sessionValidator: ((sessionId: string) => Promise<boolean>) | null = null;

  constructor() {
    events.on('log', (entry) => this.broadcastLog(entry));
    events.on('deploymentChanged', (deployment) =>
      this.broadcast({ type: 'deployment', data: deployment }),
    );
    events.on('deploymentLog', (data) => {
      this.broadcast({ type: 'deployment_log', data }, { projectId: data.projectId });
    });
    events.on('notification', (data) => {
      this.broadcast({ type: 'notification', data });
    });
    events.on('tasksChanged', (data) => {
      this.broadcast({ type: 'tasks', data });
    });
    events.on('runtime', (projectId) => {
      this.scheduleProjectBroadcast(projectId);
    });
    events.on('projectChanged', (projectId) => {
      this.scheduleProjectBroadcast(projectId);
    });
  }

  setProjectResolver(resolver: (projectId: string) => Promise<ProjectDto | null>): void {
    this.projectResolver = resolver;
  }

  setSessionValidator(validator: (sessionId: string) => Promise<boolean>): void {
    this.sessionValidator = validator;
  }

  hasClients(): boolean {
    return this.clients.size > 0;
  }

  private scheduleProjectBroadcast(projectId: string): void {
    if (!this.hasClients() || !this.projectResolver) return;
    if (this.projectPushTimers.has(projectId)) return;
    const timer = setTimeout(() => {
      this.projectPushTimers.delete(projectId);
      if (!this.hasClients() || !this.projectResolver) return;
      void this.projectResolver(projectId)
        .then((project) => {
          if (project) this.broadcastProject(project);
        })
        .catch(() => undefined);
    }, PROJECT_PUSH_DEBOUNCE_MS);
    timer.unref();
    this.projectPushTimers.set(projectId, timer);
  }

  start(): void {
    this.heartbeat = setInterval(() => {
      void this.checkClients();
    }, 30_000);
    this.heartbeat.unref();
  }

  private async checkClients(): Promise<void> {
    for (const state of [...this.clients.values()]) {
      if (!state.alive) {
        state.socket.terminate();
        this.clients.delete(state.socket);
        continue;
      }
      if (state.sessionId && this.sessionValidator) {
        const valid = await this.sessionValidator(state.sessionId).catch(() => true);
        if (!valid) {
          try {
            state.socket.close(1008, 'Session expired');
          } catch {
            state.socket.terminate();
          }
          this.clients.delete(state.socket);
          continue;
        }
      }
      state.alive = false;
      try {
        state.socket.ping();
      } catch {
        state.socket.terminate();
        this.clients.delete(state.socket);
      }
    }
  }

  stop(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    for (const timer of this.projectPushTimers.values()) clearTimeout(timer);
    this.projectPushTimers.clear();
    for (const state of this.clients.values()) {
      try {
        state.socket.close(1001, 'Server shutting down');
      } catch {
        state.socket.terminate();
      }
    }
    this.clients.clear();
  }

  add(socket: WebSocket, sessionId: string | null = null): void {
    if (this.clients.size >= MAX_WS_CLIENTS) {
      const oldest = this.clients.keys().next().value;
      if (oldest) {
        try {
          oldest.close(1008, 'Too many concurrent WebSocket connections');
        } catch {
          oldest.terminate();
        }
        this.clients.delete(oldest);
      }
    }
    const state: ClientState = { socket, sessionId, subscriptions: new Set(), alive: true };
    this.clients.set(socket, state);
    socket.on('pong', () => {
      state.alive = true;
    });
    socket.on('close', () => this.clients.delete(socket));
    socket.on('error', (error) => {
      logger.debug({ err: error }, 'websocket error');
    });
  }

  disconnectSession(sessionId: string): void {
    for (const [socket, state] of [...this.clients.entries()]) {
      if (state.sessionId === sessionId) {
        try {
          socket.close(1008, 'Signed out');
        } catch {
          socket.terminate();
        }
        this.clients.delete(socket);
      }
    }
  }

  sendHello(socket: WebSocket, daemon: DaemonInfo): void {
    this.send(socket, { type: 'hello', data: daemon });
  }

  sendTasks(socket: WebSocket, tasks: ActiveTasksSnapshot): void {
    this.send(socket, { type: 'tasks', data: tasks });
  }

  sendOverview(socket: WebSocket, overview: OverviewResponse): void {
    this.send(socket, { type: 'overview', data: overview });
  }

  subscribe(socket: WebSocket, projectId: string): void {
    const state = this.clients.get(socket);
    if (!state) return;
    if (state.subscriptions.size >= 100) return;
    state.subscriptions.add(projectId);
  }

  unsubscribe(socket: WebSocket, projectId: string): void {
    this.clients.get(socket)?.subscriptions.delete(projectId);
  }

  broadcastOverview(overview: OverviewResponse): void {
    this.broadcast({ type: 'overview', data: overview });
  }

  broadcastProject(project: ProjectDto): void {
    this.broadcast({ type: 'project', data: project });
  }

  broadcastProjectRemoved(projectId: string): void {
    this.broadcast({ type: 'project_removed', data: { projectId } });
  }

  private broadcastLog(entry: LogEntry): void {
    if (!this.hasClients()) return;
    let payload: string | null = null;
    for (const state of this.clients.values()) {
      if (state.subscriptions.has(entry.projectId) && state.socket.readyState === state.socket.OPEN) {
        payload ??= JSON.stringify({ type: 'log', data: entry } satisfies WsServerMessage);
        this.sendSerialized(state.socket, payload);
      }
    }
  }

  private broadcast(
    message: WsServerMessage,
    options: { projectId?: string } = {},
  ): void {
    if (!this.hasClients()) return;
    let payload: string | null = null;
    for (const state of this.clients.values()) {
      if (options.projectId && !state.subscriptions.has(options.projectId)) continue;
      if (state.socket.readyState !== state.socket.OPEN) continue;
      payload ??= JSON.stringify(message);
      this.sendSerialized(state.socket, payload);
    }
  }

  private send(socket: WebSocket, message: WsServerMessage): void {
    if (socket.readyState !== socket.OPEN) return;
    this.sendSerialized(socket, JSON.stringify(message));
  }

  private sendSerialized(socket: WebSocket, serialized: string): void {
    try {
      socket.send(serialized);
    } catch (error) {
      logger.debug({ err: error }, 'failed to send websocket message');
    }
  }
}
