import os from 'node:os';
import type { ManagerSettings, SystemMetrics } from '@server-manager/shared';
import { measureDirectoryBytes } from '../../lib/disk-usage.js';
import { logger } from '../../lib/logger.js';
import { LinuxProcessSampler, refreshSystemDisks, systemMetrics } from '../../lib/process-metrics.js';
import { LogManager } from '../logs/log-manager.js';
import { ProcessManager } from '../processes/process-manager.js';
import { listProjectRows } from '../projects/projects.repository.js';
import { insertSamples } from './metrics.repository.js';
import { deleteSamplesOlderThan } from './metrics.repository.js';

const SAMPLE_INTERVAL_MS = 2_000;
const PERSIST_EVERY_N_SAMPLES = 8; // ~16 seconds
const DISK_SCAN_INTERVAL_MS = 60_000; // 1 minute

export class ResourceMonitor {
  private readonly sampler = new LinuxProcessSampler();
  private timer: NodeJS.Timeout | null = null;
  private sampling = false;
  private samplesSincePersist = 0;
  private lastSystem: SystemMetrics;
  private lastCleanup = 0;
  private lastDiskScan = 0;
  private scanningDisk = false;
  private previousDaemonCpu = process.cpuUsage();
  private previousDaemonCpuAt = Date.now();
  private daemonMetrics = {
    cpuPercent: 0,
    memoryBytes: process.memoryUsage().rss,
  };

  constructor(
    private readonly processes: ProcessManager,
    private readonly logs: LogManager,
    private settings: ManagerSettings,
  ) {
    this.lastSystem = systemMetrics();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, SAMPLE_INTERVAL_MS);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  updateSettings(settings: ManagerSettings): void {
    this.settings = settings;
    this.logs.updateSettings(settings);
  }

  getSystem(): SystemMetrics {
    return this.lastSystem;
  }

  getDaemonMetrics(): { cpuPercent: number; memoryBytes: number } {
    return this.daemonMetrics;
  }

  private sampleDaemon(): void {
    const cpu = process.cpuUsage();
    const now = Date.now();
    const elapsedMs = Math.max(1, now - this.previousDaemonCpuAt);
    const deltaMicros =
      Math.max(0, cpu.user - this.previousDaemonCpu.user) +
      Math.max(0, cpu.system - this.previousDaemonCpu.system);
    this.previousDaemonCpu = cpu;
    this.previousDaemonCpuAt = now;
    const cpuCount = Math.max(1, os.cpus().length);
    const rawCpuPercent = (deltaMicros / (elapsedMs * 1000) / cpuCount) * 100;
    this.daemonMetrics = {
      cpuPercent: Math.min(100, Math.max(0, Math.round(rawCpuPercent * 10) / 10)),
      memoryBytes: process.memoryUsage().rss,
    };
  }

  async sampleNow(): Promise<SystemMetrics> {
    this.sampleDaemon();
    const roots = this.processes.getManagedRootPids();
    const metrics = await this.sampler.sample(roots.map((entry) => entry.pid));
    const byPid = new Map(roots.map((entry) => [entry.pid, entry]));
    const projectTotals = new Map<
      string,
      { cpuPercent: number; memoryBytes: number; processCount: number }
    >();
    const sampledAt = new Date();

    for (const [pid, values] of metrics) {
      const target = byPid.get(pid);
      if (!target) continue;
      this.processes.updateMetrics(target.projectId, target.runnerId, values);
      const current = projectTotals.get(target.projectId) ?? {
        cpuPercent: 0,
        memoryBytes: 0,
        processCount: 0,
      };
      current.cpuPercent = Math.min(100, current.cpuPercent + values.cpuPercent);
      current.memoryBytes += values.memoryBytes;
      current.processCount += values.processCount;
      projectTotals.set(target.projectId, current);
    }
    for (const root of roots) {
      if (!metrics.has(root.pid)) {
        this.processes.updateMetrics(root.projectId, root.runnerId, {
          cpuPercent: 0,
          memoryBytes: 0,
          processCount: 0,
        });
      }
    }

    const persist = [...projectTotals.entries()].map(([projectId, values]) => ({
      projectId,
      cpuPercent: Math.round(values.cpuPercent * 10) / 10,
      memoryBytes: values.memoryBytes,
      processCount: values.processCount,
      sampledAt,
    }));

    await refreshSystemDisks();
    this.lastSystem = systemMetrics();
    this.samplesSincePersist += 1;
    if (this.samplesSincePersist >= PERSIST_EVERY_N_SAMPLES && persist.length > 0) {
      this.samplesSincePersist = 0;
      await insertSamples(persist).catch((error: unknown) =>
        logger.warn({ err: error }, 'failed to persist resource samples'),
      );
    }
    return this.lastSystem;
  }

  async refreshProjectDiskUsage(projectId: string, directory: string): Promise<number | null> {
    try {
      const bytes = await measureDirectoryBytes(directory);
      this.processes.updateDiskUsage(projectId, bytes);
      return bytes;
    } catch (error) {
      logger.debug({ err: error, projectId, directory }, 'failed to measure project disk usage');
      return null;
    }
  }

  private async scanAllProjectDiskUsage(): Promise<void> {
    if (this.scanningDisk) return;
    this.scanningDisk = true;
    try {
      const rows = await listProjectRows();
      for (const row of rows) {
        await this.refreshProjectDiskUsage(row.id, row.installDirectory);
      }
    } catch (error) {
      logger.debug({ err: error }, 'project disk usage scan failed');
    } finally {
      this.scanningDisk = false;
    }
  }

  private async tick(): Promise<void> {
    if (this.sampling) return;
    this.sampling = true;
    try {
      await this.sampleNow();
      if (Date.now() - this.lastDiskScan >= DISK_SCAN_INTERVAL_MS) {
        this.lastDiskScan = Date.now();
        void this.scanAllProjectDiskUsage();
      }
      if (Date.now() - this.lastCleanup > 60 * 60 * 1000) {
        this.lastCleanup = Date.now();
        const cutoff = new Date(
          Date.now() - this.settings.metricsRetentionHours * 60 * 60 * 1000,
        );
        await deleteSamplesOlderThan(cutoff).catch((error: unknown) =>
          logger.warn({ err: error }, 'failed to prune resource samples'),
        );
        await this.logs.cleanup(this.settings.logRetentionDays).catch((error: unknown) =>
          logger.warn({ err: error }, 'failed to prune project logs'),
        );
      }
    } catch (error) {
      logger.warn({ err: error }, 'resource sample failed');
    } finally {
      this.sampling = false;
    }
  }
}
