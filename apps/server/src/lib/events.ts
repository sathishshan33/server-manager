import { EventEmitter } from 'node:events';
import type {
  ActiveTasksSnapshot,
  DeploymentDto,
  LogEntry,
  ProjectRuntime,
} from '@server-manager/shared';

export interface DeploymentLogEvent {
  projectId: string;
  deploymentId: string;
  stream: 'stdout' | 'stderr' | 'system';
  message: string;
  timestamp: string;
}

export interface NotificationEvent {
  level: 'info' | 'warn' | 'error';
  message: string;
}

interface ServerManagerEvents {
  runtime: [projectId: string, runtime: ProjectRuntime];
  log: [entry: LogEntry];
  deploymentLog: [event: DeploymentLogEvent];
  deploymentChanged: [deployment: DeploymentDto];
  notification: [event: NotificationEvent];
  projectChanged: [projectId: string];
  projectRemoved: [projectId: string];
  tasksChanged: [snapshot: ActiveTasksSnapshot];
}

type Handler<K extends keyof ServerManagerEvents> = (...args: ServerManagerEvents[K]) => void;

class TypedEventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(50);
  }

  on<K extends keyof ServerManagerEvents>(event: K, handler: Handler<K>): this {
    this.emitter.on(event, handler);
    return this;
  }

  off<K extends keyof ServerManagerEvents>(event: K, handler: Handler<K>): this {
    this.emitter.off(event, handler);
    return this;
  }

  emit<K extends keyof ServerManagerEvents>(event: K, ...args: ServerManagerEvents[K]): boolean {
    return this.emitter.emit(event, ...args);
  }

  removeAllListeners(): void {
    this.emitter.removeAllListeners();
  }
}

export const events = new TypedEventBus();
