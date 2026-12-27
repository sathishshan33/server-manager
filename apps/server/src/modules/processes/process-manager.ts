import { spawn, type ChildProcess } from 'node:child_process';
import { stat } from 'node:fs/promises';
import type {
  ProjectRunner,
  ProjectRunnerActionItemResult,
  ProjectRunnerRuntime,
  ProjectRuntime,
  ProjectStatus,
} from '@server-manager/shared';
import { actionQueue } from '../../lib/async-queue.js';
import { safeChildEnv } from '../../lib/child-env.js';
import { parseCommand } from '../../lib/command.js';
import { decryptJson, newId } from '../../lib/crypto.js';
import { AppError, ConflictError, errorMessage } from '../../lib/errors.js';
import { events } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';
import {
  isLinux,
  isPidAlive,
  readProcessStartTime,
  signalVerifiedProcess,
  verifyProcess,
  waitForExit,
} from '../../lib/process-identity.js';
import type { ProjectRow, ProcessSessionRow } from '../../db/schema.js';
import { findProjectRow, listProjectRows, setDesiredState } from '../projects/projects.repository.js';
import { resolveExecutionCwd } from '../projects/executions.js';
import { aggregateRunnerStatuses, parseRunners, selectRunners } from '../projects/runners.js';
import {
  parseDependencies,
  sortProjectsByDependencies,
  waitForProjectDependencies,
} from '../projects/dependencies.js';
import { LogManager } from '../logs/log-manager.js';
import {
  countSessionsByProjectRunner,
  finishSession,
  getActiveSessions,
  getLatestSessionForRunner,
  insertSession,
  setSessionRunning,
} from './sessions.repository.js';

export interface ProcessRuntimeInternal {
  projectId: string;
  runnerId: string;
  runnerLabel: string;
  runnerCommand: string;
  runnerWorkingDirectory: string;
  runnerPort: number | null;
  status: ProjectStatus;
  pid: number | null;
  sessionId: string | null;
  sessionUuid: string | null;
  startedAt: Date | null;
  processStartTime: string | null;
  command: string | null;
  cpuPercent: number;
  memoryBytes: number;
  processCount: number;
  restartCount: number;
  autoRestartAttempts: number;
  lastExitCode: number | null;
  lastExitSignal: string | null;
  autoRestartScheduled: boolean;
  adopted: boolean;
  manualStop: boolean;
  sessionFinalized: boolean;
  child: ChildProcess | null;
  projectName: string;
}

export interface StartOptions {
  auto?: boolean;
  runnerIds?: string[];
}

const RUNNING_GRACE_MS = 750;
const ADOPTION_POLL_MS = 2_000;

function runnerKey(projectId: string, runnerId: string): string {
  return `${projectId}:${runnerId}`;
}

function defaultRunnerRuntime(project: ProjectRow, runner: ProjectRunner): ProcessRuntimeInternal {
  return {
    projectId: project.id,
    runnerId: runner.id,
    runnerLabel: runner.label,
    runnerCommand: runner.command,
    runnerWorkingDirectory: runner.workingDirectory,
    runnerPort: runner.port,
    status: 'stopped',
    pid: null,
    sessionId: null,
    sessionUuid: null,
    startedAt: null,
    processStartTime: null,
    command: null,
    cpuPercent: 0,
    memoryBytes: 0,
    processCount: 0,
    restartCount: 0,
    autoRestartAttempts: 0,
    lastExitCode: null,
    lastExitSignal: null,
    autoRestartScheduled: false,
    adopted: false,
    manualStop: false,
    sessionFinalized: true,
    child: null,
    projectName: project.name,
  };
}

function toRunnerRuntimeDto(runtime: ProcessRuntimeInternal): ProjectRunnerRuntime {
  const active = runtime.status === 'running' || runtime.status === 'starting';
  return {
    runnerId: runtime.runnerId,
    label: runtime.runnerLabel,
    command: runtime.runnerCommand,
    workingDirectory: runtime.runnerWorkingDirectory,
    port: runtime.runnerPort,
    status: runtime.status,
    pid: runtime.pid,
    sessionId: runtime.sessionId,
    startedAt: runtime.startedAt?.toISOString() ?? null,
    uptimeSeconds:
      active && runtime.startedAt
        ? Math.max(0, Math.floor((Date.now() - runtime.startedAt.getTime()) / 1000))
        : null,
    cpuPercent: runtime.cpuPercent,
    memoryBytes: runtime.memoryBytes,
    processCount: runtime.processCount,
    restartCount: runtime.restartCount,
    lastExitCode: runtime.lastExitCode,
    lastExitSignal: runtime.lastExitSignal,
    autoRestartScheduled: runtime.autoRestartScheduled,
  };
}

function aggregateRuntime(
  _projectId: string,
  runners: ProcessRuntimeInternal[],
  diskBytes: number | null,
): ProjectRuntime {
  if (runners.length === 0) {
    return {
      status: 'stopped',
      pid: null,
      sessionId: null,
      startedAt: null,
      uptimeSeconds: null,
      cpuPercent: 0,
      memoryBytes: 0,
      diskBytes,
      processCount: 0,
      restartCount: 0,
      lastExitCode: null,
      lastExitSignal: null,
      autoRestartScheduled: false,
      runners: [],
    };
  }

  const runnerDtos = runners.map(toRunnerRuntimeDto);
  const status = aggregateRunnerStatuses(runners.map((r) => r.status));
  const active = runners.filter((r) => r.status === 'running' || r.status === 'starting');
  const primary = active[0] ?? runners[0]!;

  let startedAt: Date | null = null;
  for (const r of active) {
    if (r.startedAt && (!startedAt || r.startedAt < startedAt)) {
      startedAt = r.startedAt;
    }
  }

  const cpuSum = runners.reduce((sum, r) => sum + r.cpuPercent, 0);
  const memoryBytes = runners.reduce((sum, r) => sum + r.memoryBytes, 0);
  const processCount = runners.reduce((sum, r) => sum + r.processCount, 0);
  const restartCount = runners.reduce((sum, r) => sum + r.restartCount, 0);
  const autoRestartScheduled = runners.some((r) => r.autoRestartScheduled);

  return {
    status,
    pid: primary.pid,
    sessionId: primary.sessionId,
    startedAt: startedAt?.toISOString() ?? null,
    uptimeSeconds:
      active.length > 0 && startedAt
        ? Math.max(0, Math.floor((Date.now() - startedAt.getTime()) / 1000))
        : null,
    cpuPercent: Math.min(100, Math.round(cpuSum * 10) / 10),
    memoryBytes,
    diskBytes,
    processCount,
    restartCount,
    lastExitCode: primary.lastExitCode,
    lastExitSignal: primary.lastExitSignal,
    autoRestartScheduled,
    runners: runnerDtos,
  };
}

export class ProcessManager {
  private runtimes = new Map<string, Map<string, ProcessRuntimeInternal>>();
  private diskUsage = new Map<string, number | null>();
  private projects = new Map<string, ProjectRow>();
  private restartTimers = new Map<string, NodeJS.Timeout>();
  private stableTimers = new Map<string, NodeJS.Timeout>();
  private adoptionTimer: NodeJS.Timeout | null = null;
  private checkingAdoption = false;
  private autoRestartEnabled = true;
  private shuttingDown = false;
  private initialized = false;

  constructor(private readonly logs: LogManager) {}

  setAutoRestartEnabled(enabled: boolean): void {
    this.autoRestartEnabled = enabled;
  }

  private ensureProjectRunners(project: ProjectRow): Map<string, ProcessRuntimeInternal> {
    this.projects.set(project.id, project);
    const configured = parseRunners(project.runners);
    let projectMap = this.runtimes.get(project.id);
    if (!projectMap) {
      projectMap = new Map();
      this.runtimes.set(project.id, projectMap);
    }

    const configuredIds = new Set(configured.map((r) => r.id));
    for (const runner of configured) {
      const existing = projectMap.get(runner.id);
      if (existing) {
        existing.projectName = project.name;
        existing.runnerLabel = runner.label;
        existing.runnerCommand = runner.command;
        existing.runnerWorkingDirectory = runner.workingDirectory;
        existing.runnerPort = runner.port;
      } else {
        projectMap.set(runner.id, defaultRunnerRuntime(project, runner));
      }
    }

    // Remove stopped runners that were deleted from configuration.
    for (const [id, runtime] of [...projectMap.entries()]) {
      if (!configuredIds.has(id) && !runtime.pid && runtime.status === 'stopped') {
        projectMap.delete(id);
      }
    }

    return projectMap;
  }

  private orderedRunners(projectId: string): ProcessRuntimeInternal[] {
    const projectMap = this.runtimes.get(projectId);
    if (!projectMap) return [];
    const project = this.projects.get(projectId);
    if (!project) return [...projectMap.values()];

    const configured = parseRunners(project.runners);
    const ordered: ProcessRuntimeInternal[] = [];
    const seen = new Set<string>();
    for (const runner of configured) {
      const rt = projectMap.get(runner.id);
      if (rt) {
        ordered.push(rt);
        seen.add(runner.id);
      }
    }
    for (const [id, rt] of projectMap.entries()) {
      if (!seen.has(id)) ordered.push(rt);
    }
    return ordered;
  }

  getRuntime(projectId: string): ProjectRuntime {
    const project = this.projects.get(projectId);
    if (project) {
      this.ensureProjectRunners(project);
    }
    return aggregateRuntime(
      projectId,
      this.orderedRunners(projectId),
      this.diskUsage.get(projectId) ?? null,
    );
  }

  syncProjectConfig(project: ProjectRow): void {
    this.ensureProjectRunners(project);
    this.emitRuntime(project.id);
  }

  removeProject(projectId: string): void {
    const projectMap = this.runtimes.get(projectId);
    if (projectMap) {
      for (const runnerId of projectMap.keys()) {
        const key = runnerKey(projectId, runnerId);
        const restartTimer = this.restartTimers.get(key);
        if (restartTimer) {
          clearTimeout(restartTimer);
          this.restartTimers.delete(key);
        }
        this.clearStableTimer(key);
      }
    }
    this.runtimes.delete(projectId);
    this.projects.delete(projectId);
    this.diskUsage.delete(projectId);
  }

  getManagedRootPids(): Array<{ projectId: string; runnerId: string; pid: number }> {
    const result: Array<{ projectId: string; runnerId: string; pid: number }> = [];
    for (const projectMap of this.runtimes.values()) {
      for (const runtime of projectMap.values()) {
        if (
          runtime.pid &&
          (runtime.status === 'running' ||
            runtime.status === 'starting' ||
            runtime.status === 'stopping')
        ) {
          result.push({
            projectId: runtime.projectId,
            runnerId: runtime.runnerId,
            pid: runtime.pid,
          });
        }
      }
    }
    return result;
  }

  getInternalRuntimes(): ProcessRuntimeInternal[] {
    const all: ProcessRuntimeInternal[] = [];
    for (const projectMap of this.runtimes.values()) {
      for (const rt of projectMap.values()) all.push(rt);
    }
    return all;
  }

  async initialize(projects: ProjectRow[]): Promise<void> {
    this.projects = new Map(projects.map((project) => [project.id, project]));
    const active = await getActiveSessions();
    let launchCounts = new Map<string, number>();
    try {
      launchCounts = await countSessionsByProjectRunner();
    } catch (error) {
      logger.warn({ err: error }, 'could not load process launch counts');
    }

    for (const project of projects) {
      const projectMap = this.ensureProjectRunners(project);
      for (const runtime of projectMap.values()) {
        try {
          const latest = await getLatestSessionForRunner(project.id, runtime.runnerId);
          if (latest) {
            runtime.lastExitCode = latest.exitCode;
            runtime.lastExitSignal = latest.exitSignal;
            const key = runnerKey(project.id, runtime.runnerId);
            runtime.restartCount = Math.max(0, (launchCounts.get(key) ?? 1) - 1);
          }
        } catch (error) {
          logger.warn(
            { err: error, projectId: project.id, runnerId: runtime.runnerId },
            'could not load latest session',
          );
        }
      }
    }

    const adoptedRunners = new Set<string>();
    const unsafeRunners = new Set<string>();
    for (const session of active) {
      const project = this.projects.get(session.projectId);
      if (!project) {
        await finishSession(session.id, {
          status: 'lost',
          stoppedAt: new Date(),
          exitCode: null,
          exitSignal: null,
        });
        continue;
      }

      const configuredRunners = parseRunners(project.runners);
      const targetRunner =
        (session.runnerId ? configuredRunners.find((r) => r.id === session.runnerId) : undefined) ??
        configuredRunners[0];

      if (!targetRunner) {
        await finishSession(session.id, {
          status: 'lost',
          stoppedAt: new Date(),
          exitCode: null,
          exitSignal: null,
        });
        continue;
      }

      const key = runnerKey(project.id, targetRunner.id);
      if (adoptedRunners.has(key) || unsafeRunners.has(key)) {
        await finishSession(session.id, {
          status: 'lost',
          stoppedAt: new Date(),
          exitCode: null,
          exitSignal: null,
        });
        continue;
      }

      const verified = await verifyProcess({
        pid: session.pid,
        processStartTime: session.processStartTime,
        sessionUuid: session.sessionUuid,
        projectId: session.projectId,
      });

      if (verified.verified && project.desiredState === 'running') {
        await this.adoptSession(project, targetRunner, session);
        adoptedRunners.add(key);
      } else if (verified.verified && project.desiredState === 'stopped') {
        await this.stopVerifiedSession(project, session);
      } else {
        await finishSession(session.id, {
          status: 'lost',
          stoppedAt: new Date(),
          exitCode: null,
          exitSignal: null,
        });
        if (verified.alive) {
          unsafeRunners.add(key);
          const runtime = this.runtimes.get(project.id)?.get(targetRunner.id);
          if (runtime) runtime.status = 'crashed';
          logger.warn(
            { projectId: project.id, runnerId: targetRunner.id, pid: session.pid, reason: verified.reason },
            'refusing to adopt an unverified process; suppressing automatic start',
          );
        }
      }
    }

    // Restore desired-running projects that were not already adopted.
    for (const project of sortProjectsByDependencies(projects)) {
      if (project.desiredState !== 'running') continue;
      const configuredRunners = parseRunners(project.runners);
      const missingRunnerIds = configuredRunners
        .filter((runner) => {
          const key = runnerKey(project.id, runner.id);
          return !adoptedRunners.has(key) && !unsafeRunners.has(key);
        })
        .map((r) => r.id);

      if (missingRunnerIds.length === 0) continue;

      try {
        await actionQueue.run(() =>
          this.startProjectRunnersInternal(project, { auto: false, runnerIds: missingRunnerIds }),
        );
      } catch (error) {
        logger.error({ err: error, projectId: project.id }, 'failed to restore project runners');
      }
    }

    this.initialized = true;
    this.adoptionTimer = setInterval(() => {
      void this.checkAdoptedProcesses();
    }, ADOPTION_POLL_MS);
    this.adoptionTimer.unref();
    for (const project of projects) this.emitRuntime(project.id);
    logger.info(
      { projects: projects.length, adoptedRunners: adoptedRunners.size },
      'process supervisor initialized',
    );
  }

  private async adoptSession(
    project: ProjectRow,
    runner: ProjectRunner,
    session: ProcessSessionRow,
  ): Promise<void> {
    let environment: Record<string, string> = {};
    try {
      environment = decryptJson(project.environmentVariables);
    } catch (error) {
      logger.error({ err: error, projectId: project.id }, 'failed to decrypt env for adoption');
    }
    this.logs.configureProject(project.id, environment);
    const projectMap = this.ensureProjectRunners(project);
    const runtime = projectMap.get(runner.id) ?? defaultRunnerRuntime(project, runner);
    runtime.status = 'running';
    runtime.pid = session.pid;
    runtime.sessionId = session.id;
    runtime.sessionUuid = session.sessionUuid;
    runtime.startedAt = session.startedAt;
    runtime.processStartTime = session.processStartTime;
    runtime.command = session.command;
    runtime.adopted = true;
    runtime.manualStop = false;
    runtime.sessionFinalized = false;
    runtime.autoRestartScheduled = false;
    projectMap.set(runner.id, runtime);

    await this.logs.startTailing({
      projectId: project.id,
      sessionId: session.id,
      sessionUuid: session.sessionUuid,
      runnerId: runner.id,
      runnerLabel: runner.label,
      from: 'end',
    });
    await this.logs.recordSystem(
      project.id,
      session.id,
      `Adopted existing runner "${runner.label}" PID ${session.pid} after daemon restart (identity verified).`,
      { id: runner.id, label: runner.label },
    );
    logger.info(
      { projectId: project.id, runnerId: runner.id, pid: session.pid },
      'adopted running runner process',
    );
    this.emitRuntime(project.id);
  }

  private async stopVerifiedSession(
    project: ProjectRow,
    session: ProcessSessionRow,
  ): Promise<void> {
    await signalVerifiedProcess(
      {
        pid: session.pid,
        processStartTime: session.processStartTime,
        sessionUuid: session.sessionUuid,
        projectId: session.projectId,
      },
      'SIGTERM',
    );
    let exited = await waitForExit(session.pid, project.stopTimeoutMs);
    if (!exited) {
      await signalVerifiedProcess(
        {
          pid: session.pid,
          processStartTime: session.processStartTime,
          sessionUuid: session.sessionUuid,
          projectId: session.projectId,
        },
        'SIGKILL',
      );
      exited = await waitForExit(session.pid, 3_000);
    }
    await finishSession(session.id, {
      status: exited ? 'stopped' : 'lost',
      stoppedAt: new Date(),
      exitCode: null,
      exitSignal: exited ? 'SIGTERM' : null,
    });
    logger.info(
      { projectId: project.id, pid: session.pid },
      'stopped process that no longer had a running desired state',
    );
  }

  async start(
    projectId: string,
    runnerIds?: string[],
  ): Promise<{ runtime: ProjectRuntime; results: ProjectRunnerActionItemResult[] }> {
    return actionQueue.run(async () => {
      const project = await findProjectRow(projectId);
      if (!project) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
      await setDesiredState(projectId, 'running');
      const results = await this.startProjectRunnersInternal(project, {
        auto: false,
        runnerIds,
      });
      return { runtime: this.getRuntime(projectId), results };
    });
  }

  async startAuto(projectId: string, runnerId: string): Promise<void> {
    await actionQueue.run(async () => {
      const project = await findProjectRow(projectId);
      if (!project || project.desiredState !== 'running') return;
      const runner = parseRunners(project.runners).find((r) => r.id === runnerId);
      if (!runner) return;
      await this.startRunnerInternal(project, runner, { auto: true });
    });
  }

  private async startProjectRunnersInternal(
    project: ProjectRow,
    options: StartOptions,
  ): Promise<ProjectRunnerActionItemResult[]> {
    this.ensureProjectRunners(project);
    const configured = parseRunners(project.runners);
    const selected = selectRunners(configured, options.runnerIds, project.name);
    const results: ProjectRunnerActionItemResult[] = [];

    for (const runner of selected) {
      try {
        await this.startRunnerInternal(project, runner, { auto: options.auto });
        results.push({ runnerId: runner.id, label: runner.label, status: 'ok' });
      } catch (error) {
        const message = errorMessage(error);
        results.push({
          runnerId: runner.id,
          label: runner.label,
          status: 'error',
          error: message,
        });
        logger.error(
          { err: error, projectId: project.id, runnerId: runner.id, runnerLabel: runner.label },
          'failed to start runner',
        );
      }
    }

    return results;
  }

  private async startRunnerInternal(
    project: ProjectRow,
    runner: ProjectRunner,
    options: { auto?: boolean },
  ): Promise<void> {
    const projectMap = this.ensureProjectRunners(project);
    const existing = projectMap.get(runner.id);
    if (
      existing &&
      (existing.status === 'running' || existing.status === 'starting') &&
      existing.pid &&
      isPidAlive(existing.pid)
    ) {
      throw new ConflictError(`Runner "${runner.label}" is already running`);
    }

    const runtime = existing ?? defaultRunnerRuntime(project, runner);
    projectMap.set(runner.id, runtime);
    runtime.projectName = project.name;
    runtime.runnerLabel = runner.label;
    runtime.runnerCommand = runner.command;
    runtime.runnerWorkingDirectory = runner.workingDirectory;
    runtime.runnerPort = runner.port;
    runtime.manualStop = false;
    runtime.sessionFinalized = false;
    runtime.autoRestartScheduled = false;
    runtime.lastExitCode = null;
    runtime.lastExitSignal = null;
    runtime.adopted = false;
    runtime.child = null;

    if (!this.autoRestartEnabled && options.auto) {
      throw new AppError('Automatic restart is disabled', {
        statusCode: 409,
        code: 'auto_restart_disabled',
      });
    }

    await stat(project.installDirectory).catch(() => {
      throw new AppError(
        `Install directory does not exist: ${project.installDirectory}. Deploy the repository first.`,
        { statusCode: 409, code: 'directory_missing' },
      );
    });

    const cwd = await resolveExecutionCwd(project.installDirectory, runner.workingDirectory);
    const parsed = parseCommand(runner.command, `Runner "${runner.label}"`);
    let environment: Record<string, string>;
    try {
      environment = decryptJson(project.environmentVariables);
    } catch (error) {
      throw new AppError(errorMessage(error), { statusCode: 500, code: 'env_decryption_failed' });
    }
    this.logs.configureProject(project.id, environment);

    const dependencies = parseDependencies(project.dependencies);
    if (dependencies.length > 0) {
      const previousStatus = runtime.status;
      try {
        const waited = await waitForProjectDependencies(dependencies, {
          getProjectState: (depProjectId) => {
            const depRuntime = this.getRuntime(depProjectId);
            const depProject = this.projects.get(depProjectId);
            if (!depProject && depRuntime.runners.length === 0) return null;
            return {
              name: depProject?.name ?? depProjectId,
              status: depRuntime.status,
            };
          },
          onWaiting: async (pending) => {
            runtime.status = 'starting';
            this.emitRuntime(project.id);
            await logsSystemSafely(
              this.logs,
              project.id,
              null,
              `Waiting for dependencies: ${pending.join(', ')}`,
              { id: runner.id, label: runner.label },
            );
          },
        });
        if (waited) {
          await logsSystemSafely(
            this.logs,
            project.id,
            null,
            'All dependencies are active',
            { id: runner.id, label: runner.label },
          );
        }
      } catch (error) {
        runtime.status = previousStatus === 'starting' ? 'stopped' : previousStatus;
        this.emitRuntime(project.id);
        const message = errorMessage(error);
        await logsSystemSafely(
          this.logs,
          project.id,
          null,
          `Dependency check failed: ${message}`,
          { id: runner.id, label: runner.label },
        );
        throw new ConflictError(message);
      }
    }

    const sessionId = newId();
    const sessionUuid = newId();
    const startedAt = new Date();
    const { stdoutFd, stderrFd } = await this.logs.prepareSession(project.id, sessionUuid);

    runtime.status = 'starting';
    runtime.pid = null;
    runtime.sessionId = sessionId;
    runtime.sessionUuid = sessionUuid;
    runtime.startedAt = startedAt;
    runtime.processStartTime = null;
    runtime.command = parsed.raw;
    runtime.cpuPercent = 0;
    runtime.memoryBytes = 0;
    runtime.processCount = 0;
    this.emitRuntime(project.id);

    let child: ChildProcess;
    try {
      child = spawn(parsed.file, parsed.args, {
        cwd,
        env: safeChildEnv({
          ...environment,
          ...(runner.port ? { PORT: String(runner.port) } : {}),
          SERVER_MANAGER_PROJECT_ID: project.id,
          SERVER_MANAGER_RUNNER_ID: runner.id,
          SERVER_MANAGER_RUNNER_LABEL: runner.label,
          SERVER_MANAGER_SESSION_ID: sessionUuid,
        }),
        detached: true,
        windowsHide: true,
        stdio: ['ignore', stdoutFd, stderrFd],
      });
    } catch (error) {
      this.logs.closeDescriptors([stdoutFd, stderrFd]);
      runtime.status = 'crashed';
      runtime.sessionFinalized = true;
      this.emitRuntime(project.id);
      throw new AppError(`Failed to spawn ${parsed.file}: ${errorMessage(error)}`, {
        statusCode: 500,
        code: 'spawn_failed',
      });
    } finally {
      setImmediate(() => this.logs.closeDescriptors([stdoutFd, stderrFd]));
    }

    const spawnResult = await new Promise<{ ok: true } | { ok: false; error: Error }>(
      (resolve) => {
        const timeout = setTimeout(() => resolve({ ok: true }), 5_000);
        timeout.unref();
        child.once('spawn', () => {
          clearTimeout(timeout);
          resolve({ ok: true });
        });
        child.once('error', (error) => {
          clearTimeout(timeout);
          resolve({ ok: false, error });
        });
      },
    );

    if (!spawnResult.ok) {
      runtime.status = 'crashed';
      runtime.sessionFinalized = true;
      this.emitRuntime(project.id);
      await this.logs.recordSystem(
        project.id,
        null,
        `Failed to start runner "${runner.label}": ${spawnResult.error.message}`,
        { id: runner.id, label: runner.label },
      );
      throw new AppError(`Failed to start runner "${runner.label}": ${spawnResult.error.message}`, {
        statusCode: 500,
        code: 'spawn_failed',
      });
    }

    const pid = child.pid;
    if (!pid) {
      child.kill('SIGKILL');
      runtime.status = 'crashed';
      runtime.sessionFinalized = true;
      this.emitRuntime(project.id);
      throw new AppError('The runner did not provide a PID', {
        statusCode: 500,
        code: 'spawn_failed',
      });
    }

    let processStartTime: string;
    try {
      processStartTime = await readProcessStartTime(pid);
    } catch {
      processStartTime = new Date().toISOString();
    }

    runtime.pid = pid;
    runtime.processStartTime = processStartTime;
    runtime.child = child;
    child.unref();

    try {
      await insertSession({
        id: sessionId,
        projectId: project.id,
        runnerId: runner.id,
        pid,
        processStartTime,
        command: parsed.raw,
        sessionUuid,
        status: 'starting',
        startedAt,
      });
    } catch (error) {
      if (isLinux) {
        await signalVerifiedProcess(
          {
            pid,
            processStartTime,
            sessionUuid,
            projectId: project.id,
          },
          'SIGTERM',
        ).catch(() => undefined);
      } else {
        child.kill('SIGTERM');
      }
      this.logs.closeDescriptors([stdoutFd, stderrFd]);
      throw new AppError(
        `Runner database session could not be recorded: ${errorMessage(error)}`,
        { statusCode: 500, code: 'session_persist_failed' },
      );
    }

    child.once('exit', (code, signal) => {
      void this.onExit(project.id, runner.id, sessionUuid, sessionId, code, signal);
    });
    child.once('error', (error) => {
      logger.error(
        { err: error, projectId: project.id, runnerId: runner.id, pid },
        'managed runner process emitted error',
      );
    });

    if (child.exitCode !== null || child.signalCode !== null) {
      await this.onExit(
        project.id,
        runner.id,
        sessionUuid,
        sessionId,
        child.exitCode,
        child.signalCode,
      );
      throw new AppError(
        `Runner "${runner.label}" exited during startup with ${
          child.exitCode !== null ? `code ${child.exitCode}` : `signal ${child.signalCode}`
        }`,
        { statusCode: 500, code: 'startup_exited' },
      );
    }

    await this.logs.startTailing({
      projectId: project.id,
      sessionId,
      sessionUuid,
      runnerId: runner.id,
      runnerLabel: runner.label,
      from: 'start',
    });
    await this.logs.recordSystem(
      project.id,
      sessionId,
      `${options.auto ? 'Restarted' : 'Started'} runner "${runner.label}" with PID ${pid}: ${parsed.raw}`,
      { id: runner.id, label: runner.label },
    );
    this.emitRuntime(project.id);

    await new Promise((resolve) => setTimeout(resolve, RUNNING_GRACE_MS));
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new AppError(
        `Runner "${runner.label}" exited during startup with ${
          child.exitCode !== null ? `code ${child.exitCode}` : `signal ${child.signalCode}`
        }`,
        { statusCode: 500, code: 'startup_exited' },
      );
    }

    if (runtime.sessionUuid !== sessionUuid) return;
    runtime.status = 'running';
    await setSessionRunning(sessionId).catch((error: unknown) => {
      logger.warn(
        { err: error, projectId: project.id, runnerId: runner.id },
        'failed to mark runner session running',
      );
    });
    await logsSystemSafely(
      this.logs,
      project.id,
      sessionId,
      `Runner "${runner.label}" is running (PID ${pid}).`,
      { id: runner.id, label: runner.label },
    );
    this.emitRuntime(project.id);

    const key = runnerKey(project.id, runner.id);
    this.clearStableTimer(key);
    const stableTimer = setTimeout(() => {
      const current = this.runtimes.get(project.id)?.get(runner.id);
      if (current?.sessionUuid === sessionUuid) {
        current.autoRestartAttempts = 0;
        this.emitRuntime(project.id);
      }
    }, 5 * 60_000);
    stableTimer.unref();
    this.stableTimers.set(key, stableTimer);
  }

  async stop(
    projectId: string,
    options?: { runnerIds?: string[]; reason?: string },
  ): Promise<ProjectRuntime> {
    return actionQueue.run(async () => {
      const project = await findProjectRow(projectId);
      if (!project) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
      const projectMap = this.ensureProjectRunners(project);
      const targets =
        options?.runnerIds && options.runnerIds.length > 0
          ? options.runnerIds
              .map((id) => projectMap.get(id))
              .filter((r): r is ProcessRuntimeInternal => Boolean(r))
          : this.orderedRunners(projectId);

      for (const runtime of targets) {
        await this.stopRunnerInternal(project, runtime, {
          manual: true,
          reason: options?.reason ?? `Runner "${runtime.runnerLabel}" stopped by user.`,
          preserveDesiredState: Boolean(options?.runnerIds && options.runnerIds.length > 0),
        });
      }

      const anyStillRunning = this.orderedRunners(projectId).some(
        (r) => r.status === 'running' || r.status === 'starting',
      );
      if (!anyStillRunning) {
        await setDesiredState(projectId, 'stopped');
      }

      return this.getRuntime(projectId);
    });
  }

  /** Stop all runners without changing desired state. Used by deployment. */
  async stopForDeploy(project: ProjectRow, reason: string): Promise<void> {
    await actionQueue.run(async () => {
      this.ensureProjectRunners(project);
      for (const runtime of this.orderedRunners(project.id)) {
        await this.stopRunnerInternal(project, runtime, {
          manual: true,
          reason,
          preserveDesiredState: true,
        });
      }
    });
  }

  private async stopRunnerInternal(
    project: ProjectRow,
    runtime: ProcessRuntimeInternal,
    options: { manual: boolean; reason: string; preserveDesiredState: boolean },
  ): Promise<void> {
    const key = runnerKey(project.id, runtime.runnerId);
    const timer = this.restartTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.restartTimers.delete(key);
    }
    this.clearStableTimer(key);
    runtime.autoRestartScheduled = false;

    if (!runtime.pid || !isPidAlive(runtime.pid)) {
      const deadSessionId = runtime.sessionId;
      runtime.status = 'stopped';
      runtime.autoRestartScheduled = false;
      if (deadSessionId) {
        await this.logs.stopTailing(deadSessionId);
      }
      if (deadSessionId && !runtime.sessionFinalized) {
        await finishSession(deadSessionId, {
          status: 'stopped',
          stoppedAt: new Date(),
          exitCode: runtime.lastExitCode,
          exitSignal: runtime.lastExitSignal,
        });
        runtime.sessionFinalized = true;
      }
      runtime.pid = null;
      runtime.child = null;
      runtime.adopted = false;
      runtime.processStartTime = null;
      runtime.sessionUuid = null;
      runtime.sessionId = null;
      runtime.cpuPercent = 0;
      runtime.memoryBytes = 0;
      runtime.processCount = 0;
      this.emitRuntime(project.id);
      return;
    }

    runtime.manualStop = true;
    runtime.status = 'stopping';
    runtime.autoRestartScheduled = false;
    this.emitRuntime(project.id);
    await this.logs.recordSystem(project.id, runtime.sessionId, options.reason, {
      id: runtime.runnerId,
      label: runtime.runnerLabel,
    });

    const expected = {
      pid: runtime.pid,
      processStartTime: runtime.processStartTime ?? '',
      sessionUuid: runtime.sessionUuid ?? '',
      projectId: project.id,
    };

    let termSent = false;
    if (isLinux) {
      const result = await signalVerifiedProcess(expected, 'SIGTERM');
      termSent = result.sent;
      if (!result.sent) {
        logger.warn(
          { projectId: project.id, runnerId: runtime.runnerId, pid: runtime.pid, reason: result.reason },
          'refusing to SIGTERM unverified process',
        );
      }
    } else if (runtime.child) {
      runtime.child.kill('SIGTERM');
      termSent = true;
    }

    if (termSent) {
      let exited = await waitForExit(runtime.pid, project.stopTimeoutMs);
      if (!exited) {
        await this.logs.recordSystem(
          project.id,
          runtime.sessionId,
          `Runner "${runtime.runnerLabel}" did not exit after ${project.stopTimeoutMs}ms; sending SIGKILL.`,
          { id: runtime.runnerId, label: runtime.runnerLabel },
        );
        if (isLinux) {
          const result = await signalVerifiedProcess(
            {
              ...expected,
              processStartTime: runtime.processStartTime ?? '',
              sessionUuid: runtime.sessionUuid ?? '',
            },
            'SIGKILL',
          );
          if (!result.sent) {
            logger.warn({ reason: result.reason }, 'SIGKILL was not sent');
          }
        } else if (runtime.child) {
          runtime.child.kill('SIGKILL');
        }
        exited = await waitForExit(runtime.pid, 3_000);
      }
      if (!exited) {
        runtime.status = 'crashed';
        this.emitRuntime(project.id);
        throw new AppError(
          `Runner "${runtime.runnerLabel}" (PID ${runtime.pid}) did not exit after SIGKILL.`,
          { statusCode: 500, code: 'stop_failed' },
        );
      }
    } else if (isLinux) {
      if (isPidAlive(runtime.pid)) {
        runtime.status = 'crashed';
        this.emitRuntime(project.id);
        throw new AppError(
          'Refusing to signal a process that could not be verified. Inspect it manually.',
          { statusCode: 409, code: 'identity_verification_failed' },
        );
      }
    }

    const activeSessionId = runtime.sessionId;
    if (activeSessionId) {
      await this.logs.stopTailing(activeSessionId);
    }
    if (activeSessionId && !runtime.sessionFinalized) {
      await finishSession(activeSessionId, {
        status: 'stopped',
        stoppedAt: new Date(),
        exitCode: runtime.lastExitCode,
        exitSignal: runtime.lastExitSignal ?? 'SIGTERM',
      });
      runtime.sessionFinalized = true;
    }
    runtime.status = 'stopped';
    runtime.pid = null;
    runtime.child = null;
    runtime.adopted = false;
    runtime.processStartTime = null;
    runtime.sessionUuid = null;
    runtime.sessionId = null;
    runtime.autoRestartScheduled = false;
    runtime.cpuPercent = 0;
    runtime.memoryBytes = 0;
    runtime.processCount = 0;
    this.emitRuntime(project.id);
    await this.logs.recordSystem(project.id, null, `Runner "${runtime.runnerLabel}" stopped.`, {
      id: runtime.runnerId,
      label: runtime.runnerLabel,
    });
  }

  async restart(
    projectId: string,
    runnerIds?: string[],
  ): Promise<{ runtime: ProjectRuntime; results: ProjectRunnerActionItemResult[] }> {
    return actionQueue.run(async () => {
      const project = await findProjectRow(projectId);
      if (!project) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
      const projectMap = this.ensureProjectRunners(project);
      const configured = parseRunners(project.runners);

      let targetIds: string[];
      if (runnerIds && runnerIds.length > 0) {
        targetIds = runnerIds;
      } else {
        const activeIds = this.orderedRunners(projectId)
          .filter((r) => r.status === 'running' || r.status === 'starting')
          .map((r) => r.runnerId);
        targetIds = activeIds.length > 0 ? activeIds : configured.map((r) => r.id);
      }

      await setDesiredState(project.id, 'running');
      for (const id of targetIds) {
        const rt = projectMap.get(id);
        if (!rt) continue;
        await this.stopRunnerInternal(project, rt, {
          manual: true,
          reason: `Restarting runner "${rt.runnerLabel}"…`,
          preserveDesiredState: true,
        });
        rt.restartCount += 1;
        rt.autoRestartAttempts = 0;
        rt.manualStop = false;
      }

      const results = await this.startProjectRunnersInternal(
        { ...project, desiredState: 'running' },
        { auto: false, runnerIds: targetIds },
      );
      return { runtime: this.getRuntime(projectId), results };
    });
  }

  async killProcess(projectId: string, runnerIds?: string[]): Promise<ProjectRuntime> {
    return this.stop(projectId, {
      runnerIds,
      reason: 'Runner process stopped by user; project configuration kept.',
    });
  }

  updateMetrics(
    projectId: string,
    runnerId: string,
    metrics: { cpuPercent: number; memoryBytes: number; processCount: number },
  ): void {
    const runtime = this.runtimes.get(projectId)?.get(runnerId);
    if (!runtime) return;
    runtime.cpuPercent = metrics.cpuPercent;
    runtime.memoryBytes = metrics.memoryBytes;
    runtime.processCount = metrics.processCount;
  }

  updateDiskUsage(projectId: string, diskBytes: number | null): void {
    this.diskUsage.set(projectId, diskBytes);
  }

  private async onExit(
    projectId: string,
    runnerId: string,
    sessionUuid: string,
    sessionId: string,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): Promise<void> {
    const runtime = this.runtimes.get(projectId)?.get(runnerId);
    if (!runtime || runtime.sessionUuid !== sessionUuid) return;
    const wasManual = runtime.manualStop;
    runtime.child = null;
    runtime.lastExitCode = code;
    runtime.lastExitSignal = signal;
    this.clearStableTimer(runnerKey(projectId, runnerId));

    await this.logs.stopTailing(sessionId);
    if (!runtime.sessionFinalized) {
      await finishSession(sessionId, {
        status: wasManual ? 'stopped' : 'crashed',
        stoppedAt: new Date(),
        exitCode: code,
        exitSignal: signal,
      }).catch((error: unknown) =>
        logger.error({ err: error, projectId, runnerId }, 'failed to finalize process session'),
      );
      runtime.sessionFinalized = true;
    }

    if (wasManual || this.shuttingDown) {
      runtime.status = 'stopped';
      runtime.pid = null;
      runtime.sessionUuid = null;
      runtime.sessionId = null;
      this.emitRuntime(projectId);
      return;
    }

    runtime.status = 'crashed';
    runtime.pid = null;
    this.emitRuntime(projectId);
    await this.logs.recordSystem(
      projectId,
      null,
      `Runner "${runtime.runnerLabel}" exited unexpectedly with ${
        code !== null ? `code ${code}` : `signal ${signal}`
      }.`,
      { id: runtime.runnerId, label: runtime.runnerLabel },
    );

    const project = await findProjectRow(projectId).catch(() => null);
    if (!project) return;
    await this.maybeScheduleRestart(project, runnerId, code, signal);
  }

  private async maybeScheduleRestart(
    project: ProjectRow,
    runnerId: string,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): Promise<void> {
    const runtime = this.runtimes.get(project.id)?.get(runnerId);
    if (!runtime || this.shuttingDown || !this.initialized) return;
    if (project.desiredState !== 'running') return;
    if (!this.autoRestartEnabled) return;
    if (project.restartPolicy === 'never') return;
    if (project.restartPolicy === 'on-failure' && code === 0 && !signal) return;
    if (runtime.autoRestartAttempts >= project.maxRestarts) {
      await this.logs.recordSystem(
        project.id,
        null,
        `Auto-restart limit reached (${project.maxRestarts}). Runner "${runtime.runnerLabel}" remains crashed.`,
        { id: runnerId, label: runtime.runnerLabel },
      );
      events.emit('notification', {
        level: 'error',
        message: `${project.name} (${runtime.runnerLabel}) reached its restart limit (${project.maxRestarts}).`,
      });
      return;
    }
    if (runtime.autoRestartScheduled) return;

    const key = runnerKey(project.id, runnerId);
    runtime.autoRestartScheduled = true;
    runtime.restartCount += 1;
    runtime.autoRestartAttempts += 1;
    this.emitRuntime(project.id);
    await this.logs.recordSystem(
      project.id,
      null,
      `Restarting runner "${runtime.runnerLabel}" in ${project.restartDelayMs}ms (attempt ${runtime.autoRestartAttempts}/${project.maxRestarts}, policy: ${project.restartPolicy}).`,
      { id: runnerId, label: runtime.runnerLabel },
    );

    const timer = setTimeout(() => {
      this.restartTimers.delete(key);
      const current = this.runtimes.get(project.id)?.get(runnerId);
      if (!current) return;
      current.autoRestartScheduled = false;
      this.emitRuntime(project.id);
      void this.startAuto(project.id, runnerId).catch(async (error: unknown) => {
        const latest = this.runtimes.get(project.id)?.get(runnerId);
        if (latest) {
          latest.status = 'crashed';
          latest.autoRestartScheduled = false;
          this.emitRuntime(project.id);
        }
        await this.logs.recordSystem(
          project.id,
          null,
          `Auto-restart failed for runner "${runtime.runnerLabel}": ${errorMessage(error)}`,
          { id: runnerId, label: runtime.runnerLabel },
        );
        events.emit('notification', {
          level: 'error',
          message: `Auto-restart failed for ${project.name} (${runtime.runnerLabel}): ${errorMessage(error)}`,
        });
      });
    }, project.restartDelayMs);
    timer.unref();
    this.restartTimers.set(key, timer);
  }

  private async checkAdoptedProcesses(): Promise<void> {
    if (this.checkingAdoption || this.shuttingDown) return;
    this.checkingAdoption = true;
    try {
      for (const runtime of this.getInternalRuntimes()) {
        if (!runtime.adopted || runtime.status !== 'running' || !runtime.pid) continue;
        if (!isPidAlive(runtime.pid)) {
          await this.handleAdoptedLoss(runtime, 'Process disappeared');
          continue;
        }
        const verified = await verifyProcess({
          pid: runtime.pid,
          processStartTime: runtime.processStartTime ?? '',
          sessionUuid: runtime.sessionUuid ?? '',
          projectId: runtime.projectId,
        });
        if (!verified.verified) {
          await this.handleAdoptedLoss(
            runtime,
            `Process identity could not be verified: ${verified.reason}`,
          );
        }
      }
    } finally {
      this.checkingAdoption = false;
    }
  }

  private async handleAdoptedLoss(
    runtime: ProcessRuntimeInternal,
    reason: string,
  ): Promise<void> {
    if (!runtime.pid || runtime.status !== 'running') return;
    const project = await findProjectRow(runtime.projectId).catch(() => null);
    const sessionId = runtime.sessionId;
    runtime.status = 'crashed';
    runtime.adopted = false;
    runtime.pid = null;
    runtime.sessionUuid = null;
    runtime.sessionId = null;
    runtime.sessionFinalized = true;
    this.emitRuntime(runtime.projectId);
    if (sessionId) {
      await this.logs.stopTailing(sessionId);
      await finishSession(sessionId, {
        status: 'lost',
        stoppedAt: new Date(),
        exitCode: null,
        exitSignal: null,
      }).catch(() => undefined);
    }
    await this.logs.recordSystem(
      runtime.projectId,
      null,
      `Runner "${runtime.runnerLabel}": ${reason}; marking session lost.`,
      { id: runtime.runnerId, label: runtime.runnerLabel },
    );
    if (project) await this.maybeScheduleRestart(project, runtime.runnerId, null, null);
  }

  private emitRuntime(projectId: string): void {
    events.emit('runtime', projectId, this.getRuntime(projectId));
  }

  private clearStableTimer(key: string): void {
    const timer = this.stableTimers.get(key);
    if (timer) clearTimeout(timer);
    this.stableTimers.delete(key);
  }

  async shutdown(mode: 'preserve' | 'stop'): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.adoptionTimer) clearInterval(this.adoptionTimer);
    for (const timer of this.restartTimers.values()) clearTimeout(timer);
    this.restartTimers.clear();
    for (const timer of this.stableTimers.values()) clearTimeout(timer);
    this.stableTimers.clear();

    if (mode === 'preserve') {
      logger.info(
        { preserved: this.getManagedRootPids().length },
        'preserving managed applications across daemon shutdown',
      );
      for (const runtime of this.getInternalRuntimes()) {
        if (runtime.sessionId) await this.logs.stopTailing(runtime.sessionId);
      }
      await this.logs.flushPending();
      return;
    }

    const projects = await listProjectRows();
    for (const project of projects) {
      const runners = this.orderedRunners(project.id);
      for (const runtime of runners) {
        if (!runtime.pid) continue;
        try {
          await actionQueue.run(() =>
            this.stopRunnerInternal(project, runtime, {
              manual: true,
              reason: 'Application manager is shutting down.',
              preserveDesiredState: true,
            }),
          );
        } catch (error) {
          logger.error(
            { err: error, projectId: project.id, runnerId: runtime.runnerId },
            'failed to stop runner during shutdown',
          );
        }
      }
    }
    await this.logs.flushPending();
    logger.info('all managed applications stopped');
  }
}

async function logsSystemSafely(
  logs: LogManager,
  projectId: string,
  sessionId: string | null,
  message: string,
  runner?: { id?: string | null; label?: string | null },
): Promise<void> {
  await logs.recordSystem(projectId, sessionId, message, runner).catch((error: unknown) => {
    logger.warn({ err: error, projectId }, 'failed to write system log');
  });
}
