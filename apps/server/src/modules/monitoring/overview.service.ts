import type { DaemonInfo, OverviewResponse } from '@server-manager/shared';
import { config } from '../../config.js';
import { listRecentDeployments } from '../deployments/deployments.repository.js';
import { toDeploymentDto } from '../../lib/format.js';
import { ProjectsService } from '../projects/projects.service.js';
import { getFirewallServiceInfo } from '../firewall/ufw-client.js';
import { ResourceMonitor } from './resource-monitor.js';

export class OverviewService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly monitor: ResourceMonitor,
  ) {}

  daemonInfo(): DaemonInfo {
    const metrics = this.monitor.getDaemonMetrics();
    return {
      status: 'online',
      pid: process.pid,
      version: config.version,
      startedAt: config.startedAt.toISOString(),
      uptimeSeconds: Math.floor((Date.now() - config.startedAt.getTime()) / 1000),
      shutdownMode: config.shutdownMode,
      host: config.host,
      port: config.port,
      cpuPercent: metrics.cpuPercent,
      memoryBytes: metrics.memoryBytes,
    };
  }

  async build(): Promise<OverviewResponse> {
    const [projects, deploymentRows, firewall] = await Promise.all([
      this.projects.list(),
      listRecentDeployments(8),
      getFirewallServiceInfo(),
    ]);
    const system = this.monitor.getSystem();
    const running = projects.filter(
      (project) =>
        project.runtime.status === 'running' ||
        project.runtime.status === 'starting' ||
        project.runtime.status === 'stopping',
    ).length;
    const crashed = projects.filter((project) => project.runtime.status === 'crashed').length;
    const stopped = projects.filter((project) => project.runtime.status === 'stopped').length;
    const daemon = this.daemonInfo();

    return {
      stats: {
        totalProjects: projects.length,
        runningProjects: running,
        stoppedProjects: stopped,
        crashedProjects: crashed,
        totalCpuPercent:
          Math.round(
            projects.reduce((total, project) => total + project.runtime.cpuPercent, 0) * 10,
          ) / 10,
        totalMemoryBytes: projects.reduce(
          (total, project) => total + project.runtime.memoryBytes,
          0,
        ),
        memoryPercent: system.memoryPercent,
        systemUptimeSeconds: system.uptimeSeconds,
        daemonUptimeSeconds: daemon.uptimeSeconds,
      },
      system,
      daemon,
      firewall,
      projects,
      recentDeployments: deploymentRows.map((row) =>
        toDeploymentDto(row, row.projectName),
      ),
    };
  }
}
