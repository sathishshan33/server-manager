import { spawn, type ChildProcess } from 'node:child_process';
import { stat } from 'node:fs/promises';
import type { ProjectRuntime, ProjectStatus } from '@server-manager/shared';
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
import { parseExecutions, requireRunnerExecution, resolveExecutionCwd } from '../projects/executions.js';
import {
  parseDependencies,
  sortProjectsByDependencies,
  waitForProjectDependencies,
} from '../projects/dependencies.js';
import { LogManager } from '../logs/log-manager.js';
import {
  countSessionsByProject,
  finishSession,
  getActiveSessions,
  getLatestSession,
  insertSession,
  setSessionRunning,
} from './sessions.repository.js';

export interface ProcessRuntimeInternal {
  projectId: string;
  status: ProjectStatus;
  pid: number | null;
  sessionId: string | null;
  sessionUuid: string | null;
  startedAt: Date | null;
  processStartTime: string | null;
  command: string | null;
  cpuPercent: number;
  memoryBytes: number;
  diskBytes: number | null;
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
  restartOfManual?: boolean;
}

const RUNNING_GRACE_MS = 750;
const ADOPTION_POLL_MS = 2_000;

function defaultRuntime(project: ProjectRow): ProcessRuntimeInternal {
  return {
    projectId: project.id,
    status: 'stopped',
    pid: null,
    sessionId: null,
    sessionUuid: null,
    startedAt: null,
    processStartTime: null,
    command: null,
    cpuPercent: 0,
    memoryBytes: 0,
    diskBytes: null,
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

export function toProjectRuntime(runtime: ProcessRuntimeInternal): ProjectRuntime {
  const active = runtime.status === 'running' || runtime.status === 'starting';
  return {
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
    diskBytes: runtime.diskBytes,
    processCount: runtime.processCount,
    restartCount: runtime.restartCount,
    lastExitCode: runtime.lastExitCode,
    lastExitSignal: runtime.lastExitSignal,
    autoRestartScheduled: runtime.autoRestartScheduled,
  };
}

export class ProcessManager {
  private runtimes = new Map<string, ProcessRuntimeInternal>();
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

  getRuntime(projectId: string): ProjectRuntime {
    const runtime = this.runtimes.get(projectId);
    if (!runtime) {
      return {
        status: 'stopped',
        pid: null,
        sessionId: null,
        startedAt: null,
        uptimeSeconds: null,
        cpuPercent: 0,
        memoryBytes: 0,
        diskBytes: null,
        processCount: 0,
        restartCount: 0,
        lastExitCode: null,
        lastExitSignal: null,
        autoRestartScheduled: false,
      };
    }
    return toProjectRuntime(runtime);
  }

  getManagedRootPids(): Array<{ projectId: string; pid: number }> {
    return [...this.runtimes.values()]
      .filter(
        (runtime) =>
          runtime.pid &&
          (runtime.status === 'running' ||
            runtime.status === 'starting' ||
            runtime.status === 'stopping'),
      )
      .map((runtime) => ({ projectId: runtime.projectId, pid: runtime.pid as number }));
  }

  getInternalRuntimes(): ProcessRuntimeInternal[] {
    return [...this.runtimes.values()];
  }

  async initialize(projects: ProjectRow[]): Promise<void> {
    this.projects = new Map(projects.map((project) => [project.id, project]));
    const active = await getActiveSessions();
    let launchCounts = new Map<string, number>();
    try {
      launchCounts = await countSessionsByProject();
    } catch (error) {
      logger.warn({ err: error }, 'could not load process launch counts');
    }
    for (const project of projects) {
      this.runtimes.set(project.id, defaultRuntime(project));
      try {
        const latest = await getLatestSession(project.id);
        if (latest) {
          const runtime = this.runtimes.get(project.id);
          if (runtime) {
            runtime.lastExitCode = latest.exitCode;
            runtime.lastExitSignal = latest.exitSignal;
            // The first launch is not a restart; every later session is.
            runtime.restartCount = Math.max(0, (launchCounts.get(project.id) ?? 1) - 1);
          }
        }
      } catch (error) {
        logger.warn({ err: error, projectId: project.id }, 'could not load latest session');
      }
    }

    // First, recover verified processes and reject PID reuse.
    const adoptedProjects = new Set<string>();
    const unsafeProjects = new Set<string>();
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
      if (adoptedProjects.has(project.id) || unsafeProjects.has(project.id)) {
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
        await this.adoptSession(project, session);
        adoptedProjects.add(project.id);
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
          unsafeProjects.add(project.id);
          const runtime = this.runtimes.get(project.id);
          if (runtime) runtime.status = 'crashed';
          logger.warn(
            { projectId: project.id, pid: session.pid, reason: verified.reason },
            'refusing to adopt an unverified process; suppressing automatic start',
          );
        }
      }
    }

    // Start everything whose desired state is running but which was not adopted,
    // ordered so project dependencies start before their dependents.
    for (const project of sortProjectsByDependencies(projects)) {
      if (
        project.desiredState !== 'running' ||
        adoptedProjects.has(project.id) ||
        unsafeProjects.has(project.id)
      ) {
        continue;
      }
      try {
        await actionQueue.run(() => this.startInternal(project, { auto: false }));
      } catch (error) {
        const runtime = this.runtimes.get(project.id);
        if (runtime) {
          runtime.status = 'crashed';
          runtime.autoRestartScheduled = false;
          this.emitRuntime(project.id);
        }
        await this.logs.recordSystem(
          project.id,
          null,
          `Recovery failed to start ${project.name}: ${errorMessage(error)}`,
        );
        logger.error({ err: error, projectId: project.id }, 'failed to restore project');
      }
    }

    this.initialized = true;
    this.adoptionTimer = setInterval(() => {
      void this.checkAdoptedProcesses();
    }, ADOPTION_POLL_MS);
    this.adoptionTimer.unref();
    for (const project of projects) this.emitRuntime(project.id);
    logger.info(
      { projects: projects.length, adopted: adoptedProjects.size },
      'process supervisor initialized',
    );
  }

  private async adoptSession(project: ProjectRow, session: ProcessSessionRow): Promise<void> {
    let environment: Record<string, string> = {};
    try {
      environment = decryptJson(project.environmentVariables);
    } catch (error) {
      logger.error({ err: error, projectId: project.id }, 'failed to decrypt env for adoption');
    }
    this.logs.configureProject(project.id, environment);
    const runtime = this.runtimes.get(project.id) ?? defaultRuntime(project);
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
    this.runtimes.set(project.id, runtime);
    await this.logs.startTailing({
      projectId: project.id,
      sessionId: session.id,
      sessionUuid: session.sessionUuid,
      from: 'end',
    });
    await this.logs.recordSystem(
      project.id,
      session.id,
      `Adopted existing process PID ${session.pid} after daemon restart (identity verified).`,
    );
    logger.info({ projectId: project.id, pid: session.pid }, 'adopted running process');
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

  async start(projectId: string): Promise<ProjectRuntime> {
    return actionQueue.run(async () => {
      const project = await findProjectRow(projectId);
      if (!project) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
      await setDesiredState(projectId, 'running');
      await this.startInternal(project, { auto: false });
      return this.getRuntime(projectId);
    });
  }

  async startAuto(projectId: string): Promise<void> {
    await actionQueue.run(async () => {
      const project = await findProjectRow(projectId);
      if (!project || project.desiredState !== 'running') return;
      await this.startInternal(project, { auto: true });
    });
  }

  private async startInternal(project: ProjectRow, options: StartOptions): Promise<void> {
    const existing = this.runtimes.get(project.id);
    if (
      existing &&
      (existing.status === 'running' || existing.status === 'starting') &&
      existing.pid &&
      isPidAlive(existing.pid)
    ) {
      throw new ConflictError(`${project.name} already has a running managed process`);
    }

    const runtime = existing ?? defaultRuntime(project);
    this.runtimes.set(project.id, runtime);
    this.projects.set(project.id, project);
    runtime.projectName = project.name;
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

    const runner = requireRunnerExecution(parseExecutions(project.executions), project.name);
    const cwd = await resolveExecutionCwd(project.installDirectory, runner.workingDirectory);
    const parsed = parseCommand(runner.command, `Runner execution "${runner.label}"`);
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
            const depRuntime = this.runtimes.get(depProjectId);
            const depProject = this.projects.get(depProjectId);
            if (!depRuntime && !depProject) {
              return null;
            }
            return {
              name: depProject?.name ?? depRuntime?.projectName ?? depProjectId,
              status: depRuntime?.status ?? 'stopped',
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
            );
          },
        });
        if (waited) {
          await logsSystemSafely(this.logs, project.id, null, 'All dependencies are active');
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
          SERVER_MANAGER_PROJECT_ID: project.id,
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
      // The child inherited duplicates; close the parent copies.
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
        `Failed to start ${parsed.raw}: ${spawnResult.error.message}`,
      );
      throw new AppError(`Failed to start application: ${spawnResult.error.message}`, {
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
      throw new AppError('The application did not provide a PID', {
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
      } else if (child) {
        child.kill('SIGTERM');
      }
      this.logs.closeDescriptors([stdoutFd, stderrFd]);
      throw new AppError(
        `Application database session could not be recorded: ${errorMessage(error)}`,
        { statusCode: 500, code: 'session_persist_failed' },
      );
    }

    child.once('exit', (code, signal) => {
      void this.onExit(project.id, sessionUuid, sessionId, code, signal);
    });
    child.once('error', (error) => {
      logger.error({ err: error, projectId: project.id, pid }, 'managed process emitted error');
    });
    // 'exit' may have fired between spawn and listener attachment.
    if (child.exitCode !== null || child.signalCode !== null) {
      await this.onExit(project.id, sessionUuid, sessionId, child.exitCode, child.signalCode);
      throw new AppError(
        `${project.name} exited during startup with ${
          child.exitCode !== null ? `code ${child.exitCode}` : `signal ${child.signalCode}`
        }`,
        { statusCode: 500, code: 'startup_exited' },
      );
    }

    await this.logs.startTailing({
      projectId: project.id,
      sessionId,
      sessionUuid,
      from: 'start',
    });
    await this.logs.recordSystem(
      project.id,
      sessionId,
      `${options.auto ? 'Restarted' : 'Started'} ${project.name} with PID ${pid}: ${parsed.raw}`,
    );
    this.emitRuntime(project.id);

    await new Promise((resolve) => setTimeout(resolve, RUNNING_GRACE_MS));
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new AppError(
        `${project.name} exited during startup with ${
          child.exitCode !== null ? `code ${child.exitCode}` : `signal ${child.signalCode}`
        }`,
        { statusCode: 500, code: 'startup_exited' },
      );
    }

    if (runtime.sessionUuid !== sessionUuid) return;
    runtime.status = 'running';
    await setSessionRunning(sessionId).catch((error: unknown) => {
      logger.warn({ err: error, projectId: project.id }, 'failed to mark session running');
    });
    await logsSystemSafely(
      this.logs,
      project.id,
      sessionId,
      `${project.name} is running (PID ${pid}).`,
    );
    this.emitRuntime(project.id);

    const stableTimer = setTimeout(() => {
      const current = this.runtimes.get(project.id);
      if (current?.sessionUuid === sessionUuid) {
        current.autoRestartAttempts = 0;
        this.emitRuntime(project.id);
      }
    }, 5 * 60_000);
    stableTimer.unref();
    this.stableTimers.set(project.id, stableTimer);
  }

  async stop(projectId: string, reason = 'Stopped by user'): Promise<ProjectRuntime> {
    return actionQueue.run(async () => {
      const project = await findProjectRow(projectId);
      if (!project) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
      await setDesiredState(projectId, 'stopped');
      await this.stopInternal(project, { manual: true, reason, preserveDesiredState: false });
      return this.getRuntime(projectId);
    });
  }

  /** Stop without changing desired state. Used by deployment. */
  async stopForDeploy(project: ProjectRow, reason: string): Promise<void> {
    await actionQueue.run(() =>
      this.stopInternal(project, { manual: true, reason, preserveDesiredState: true }),
    );
  }

  private async stopInternal(
    project: ProjectRow,
    options: { manual: boolean; reason: string; preserveDesiredState: boolean },
  ): Promise<void> {
    const runtime = this.runtimes.get(project.id) ?? defaultRuntime(project);
    this.runtimes.set(project.id, runtime);
    const timer = this.restartTimers.get(project.id);
    if (timer) {
      clearTimeout(timer);
      this.restartTimers.delete(project.id);
    }
    runtime.autoRestartScheduled = false;

    if (!options.preserveDesiredState) {
      await setDesiredState(project.id, 'stopped');
    }

    if (!runtime.pid || !isPidAlive(runtime.pid)) {
      runtime.status = 'stopped';
      runtime.autoRestartScheduled = false;
      if (runtime.sessionId && !runtime.sessionFinalized) {
        await finishSession(runtime.sessionId, {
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
    await this.logs.recordSystem(project.id, runtime.sessionId, options.reason);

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
          { projectId: project.id, pid: runtime.pid, reason: result.reason },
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
          `Process did not exit after ${project.stopTimeoutMs}ms; sending SIGKILL.`,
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
          `Process ${runtime.pid} did not exit after SIGKILL. Refusing to pretend it stopped.`,
          { statusCode: 500, code: 'stop_failed' },
        );
      }
    } else if (isLinux) {
      // No verified signal was sent. Verify whether it disappeared naturally.
      if (isPidAlive(runtime.pid)) {
        runtime.status = 'crashed';
        this.emitRuntime(project.id);
        throw new AppError(
          'Refusing to signal a process that could not be verified. Inspect it manually.',
          { statusCode: 409, code: 'identity_verification_failed' },
        );
      }
    }

    if (runtime.sessionId && !runtime.sessionFinalized) {
      await finishSession(runtime.sessionId, {
        status: 'stopped',
        stoppedAt: new Date(),
        exitCode: runtime.lastExitCode,
        exitSignal: runtime.lastExitSignal ?? 'SIGTERM',
      });
      runtime.sessionFinalized = true;
    }
    runtime.status = options.preserveDesiredState ? 'stopped' : 'stopped';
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
    await this.logs.recordSystem(project.id, null, `${project.name} stopped.`);
  }

  async restart(projectId: string): Promise<ProjectRuntime> {
    return actionQueue.run(async () => {
      const project = await findProjectRow(projectId);
      if (!project) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
      await setDesiredState(project.id, 'running');
      await this.stopInternal(project, {
        manual: true,
        reason: 'Restarting application…',
        preserveDesiredState: true,
      });
      const runtime = this.runtimes.get(project.id);
      if (runtime) {
        runtime.restartCount += 1;
        runtime.autoRestartAttempts = 0;
        runtime.manualStop = false;
      }
      await this.startInternal({ ...project, desiredState: 'running' }, { auto: false });
      return this.getRuntime(projectId);
    });
  }

  async killProcess(projectId: string): Promise<ProjectRuntime> {
    return this.stop(projectId, 'Application process deleted by user; project configuration kept.');
  }

  updateMetrics(
    projectId: string,
    metrics: { cpuPercent: number; memoryBytes: number; processCount: number },
  ): void {
    const runtime = this.runtimes.get(projectId);
    if (!runtime) return;
    runtime.cpuPercent = metrics.cpuPercent;
    runtime.memoryBytes = metrics.memoryBytes;
    runtime.processCount = metrics.processCount;
  }

  updateDiskUsage(projectId: string, diskBytes: number | null): void {
    const runtime = this.runtimes.get(projectId);
    if (!runtime) return;
    runtime.diskBytes = diskBytes;
  }

  private async onExit(
    projectId: string,
    sessionUuid: string,
    sessionId: string,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): Promise<void> {
    const runtime = this.runtimes.get(projectId);
    if (!runtime || runtime.sessionUuid !== sessionUuid) return;
    const wasManual = runtime.manualStop;
    runtime.child = null;
    runtime.lastExitCode = code;
    runtime.lastExitSignal = signal;
    this.clearStableTimer(projectId);

    await this.logs.stopTailing(sessionId);
    if (!runtime.sessionFinalized) {
      await finishSession(sessionId, {
        status: wasManual ? 'stopped' : 'crashed',
        stoppedAt: new Date(),
        exitCode: code,
        exitSignal: signal,
      }).catch((error: unknown) =>
        logger.error({ err: error, projectId }, 'failed to finalize process session'),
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
      `${runtime.projectName} exited unexpectedly with ${
        code !== null ? `code ${code}` : `signal ${signal}`
      }.`,
    );

    const project = await findProjectRow(projectId).catch(() => null);
    if (!project) return;
    await this.maybeScheduleRestart(project, code, signal);
  }

  private async maybeScheduleRestart(
    project: ProjectRow,
    code: number | null,
    signal: NodeJS.Signals | null,
  ): Promise<void> {
    const runtime = this.runtimes.get(project.id);
    if (!runtime || this.shuttingDown || !this.initialized) return;
    if (project.desiredState !== 'running') return;
    if (!this.autoRestartEnabled) return;
    if (project.restartPolicy === 'never') return;
    if (project.restartPolicy === 'on-failure' && code === 0 && !signal) return;
    if (runtime.autoRestartAttempts >= project.maxRestarts) {
      await this.logs.recordSystem(
        project.id,
        null,
        `Auto-restart limit reached (${project.maxRestarts}). ${project.name} remains crashed.`,
      );
      events.emit('notification', {
        level: 'error',
        message: `${project.name} reached its restart limit (${project.maxRestarts}).`,
      });
      return;
    }
    if (runtime.autoRestartScheduled) return;

    runtime.autoRestartScheduled = true;
    runtime.restartCount += 1;
    runtime.autoRestartAttempts += 1;
    this.emitRuntime(project.id);
    await this.logs.recordSystem(
      project.id,
      null,
      `Restarting in ${project.restartDelayMs}ms (attempt ${runtime.autoRestartAttempts}/${project.maxRestarts}, policy: ${project.restartPolicy}).`,
    );

    const timer = setTimeout(() => {
      this.restartTimers.delete(project.id);
      const current = this.runtimes.get(project.id);
      if (!current) return;
      current.autoRestartScheduled = false;
      this.emitRuntime(project.id);
      void this.startAuto(project.id).catch(async (error: unknown) => {
        const latest = this.runtimes.get(project.id);
        if (latest) {
          latest.status = 'crashed';
          latest.autoRestartScheduled = false;
          this.emitRuntime(project.id);
        }
        await this.logs.recordSystem(
          project.id,
          null,
          `Auto-restart failed: ${errorMessage(error)}`,
        );
        events.emit('notification', {
          level: 'error',
          message: `Auto-restart failed for ${project.name}: ${errorMessage(error)}`,
        });
      });
    }, project.restartDelayMs);
    timer.unref();
    this.restartTimers.set(project.id, timer);
  }

  private async checkAdoptedProcesses(): Promise<void> {
    if (this.checkingAdoption || this.shuttingDown) return;
    this.checkingAdoption = true;
    try {
      for (const runtime of this.runtimes.values()) {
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
      await finishSession(sessionId, {
        status: 'lost',
        stoppedAt: new Date(),
        exitCode: null,
        exitSignal: null,
      }).catch(() => undefined);
    }
    await this.logs.recordSystem(runtime.projectId, null, `${reason}; marking session lost.`);
    if (project) await this.maybeScheduleRestart(project, null, null);
  }

  private emitRuntime(projectId: string): void {
    const runtime = this.runtimes.get(projectId);
    if (!runtime) return;
    events.emit('runtime', projectId, toProjectRuntime(runtime));
  }

  private clearStableTimer(projectId: string): void {
    const timer = this.stableTimers.get(projectId);
    if (timer) clearTimeout(timer);
    this.stableTimers.delete(projectId);
  }

  async shutdown(mode: 'preserve' | 'stop'): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    if (this.adoptionTimer) clearInterval(this.adoptionTimer);
    for (const timer of this.restartTimers.values()) clearTimeout(timer);
    this.restartTimers.clear();

    if (mode === 'preserve') {
      logger.info(
        { preserved: this.getManagedRootPids().length },
        'preserving managed applications across daemon shutdown',
      );
      for (const runtime of this.runtimes.values()) {
        if (runtime.sessionId) await this.logs.stopTailing(runtime.sessionId);
      }
      await this.logs.flushPending();
      return;
    }

    const projects = await listProjectRows();
    for (const project of projects) {
      const runtime = this.runtimes.get(project.id);
      if (!runtime?.pid) continue;
      try {
        await actionQueue.run(() =>
          this.stopInternal(project, {
            manual: true,
            reason: 'Application manager is shutting down.',
            preserveDesiredState: true,
          }),
        );
      } catch (error) {
        logger.error({ err: error, projectId: project.id }, 'failed to stop app during shutdown');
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
): Promise<void> {
  await logs.recordSystem(projectId, sessionId, message).catch((error: unknown) => {
    logger.warn({ err: error, projectId }, 'failed to write system log');
  });
}
