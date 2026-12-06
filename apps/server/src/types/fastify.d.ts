import type { AuthService } from '../modules/auth/auth.service.js';
import type { SettingsService } from '../modules/settings/settings.service.js';
import type { ProjectsService } from '../modules/projects/projects.service.js';
import type { DeploymentManager } from '../modules/deployments/deployment-manager.js';
import type { GitManager } from '../modules/git/git-manager.js';
import type { LogManager } from '../modules/logs/log-manager.js';
import type { ProcessManager } from '../modules/processes/process-manager.js';
import type { ResourceMonitor } from '../modules/monitoring/resource-monitor.js';
import type { RealtimeHub } from '../modules/realtime/realtime-hub.js';
import type { UptimeMonitor } from '../modules/uptime/uptime-monitor.js';
import type { UptimeArchiver } from '../modules/uptime/uptime-archive.js';
import type { AuthenticatedUser } from './internal.js';

declare module 'fastify' {
  interface FastifyInstance {
    authService: AuthService;
    settingsService: SettingsService;
    projectsService: ProjectsService;
    deploymentManager: DeploymentManager;
    gitManager: GitManager;
    logManager: LogManager;
    processManager: ProcessManager;
    resourceMonitor: ResourceMonitor;
    realtimeHub: RealtimeHub;
    uptimeMonitor: UptimeMonitor;
    uptimeArchiver: UptimeArchiver;
    shutdownDaemon: (signal: string) => Promise<void>;
  }

  interface FastifyRequest {
    user: AuthenticatedUser | null;
  }
}
