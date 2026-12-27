import type {
  ActiveDeploymentTask,
  ActiveGroupActionTask,
  ActiveManualExecutionTask,
  ActiveProjectActionTask,
  ActiveSystemTasks,
  ActiveTasksSnapshot,
  LogType,
  ManualExecutionRunResult,
  ProjectLifecycleTaskAction,
} from '@server-manager/shared';
import { ConflictError } from './errors.js';
import { events } from './events.js';

const MAX_LIVE_DEPLOYMENT_LOG_BYTES = 2 * 1024 * 1024;
const MAX_LIVE_MANUAL_LOGS = 400;
const MAX_STORED_MANUAL_RESULTS_PER_PROJECT = 10;
const MAX_STORED_MANUAL_OUTPUT_CHARS = 64 * 1024;
const THROTTLE_LOG_BROADCAST_MS = 250;

interface InternalDeploymentTask extends ActiveDeploymentTask {
  logParts: string[];
  logBytes: number;
  truncated: boolean;
}

class TaskRegistry {
  private deploymentsByProject = new Map<string, InternalDeploymentTask>();
  private deploymentsById = new Map<string, InternalDeploymentTask>();
  private projectActions = new Map<string, ActiveProjectActionTask>();
  private manualExecutions = new Map<string, ActiveManualExecutionTask>();
  private recentManualResults = new Map<string, Map<string, ManualExecutionRunResult>>();
  private groupActions = new Map<string, ActiveGroupActionTask>();
  private systemTasks: ActiveSystemTasks = {
    databaseDumpRunning: false,
    maintenanceRunning: false,
    uptimeCheckRunning: false,
    tunnelSyncRunning: false,
  };
  private throttleTimer: NodeJS.Timeout | null = null;

  snapshot(): ActiveTasksSnapshot {
    const recentResultsRecord: Record<string, Record<string, ManualExecutionRunResult>> = {};
    for (const [projectId, byExec] of this.recentManualResults.entries()) {
      recentResultsRecord[projectId] = Object.fromEntries(byExec.entries());
    }

    return {
      deployments: [...this.deploymentsByProject.values()].map(
        ({ logParts: _lp, logBytes: _lb, truncated: _tr, ...task }) => ({ ...task }),
      ),
      projectActions: [...this.projectActions.values()].map((task) => ({ ...task })),
      manualExecutions: [...this.manualExecutions.values()].map((task) => ({
        ...task,
        logs: [...task.logs],
      })),
      recentManualResults: recentResultsRecord,
      groupActions: [...this.groupActions.values()].map((task) => ({ ...task })),
      system: { ...this.systemTasks },
    };
  }

  private emitNow(): void {
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    events.emit('tasksChanged', this.snapshot());
  }

  private emitThrottled(): void {
    if (this.throttleTimer) return;
    this.throttleTimer = setTimeout(() => {
      this.throttleTimer = null;
      events.emit('tasksChanged', this.snapshot());
    }, THROTTLE_LOG_BROADCAST_MS);
    this.throttleTimer.unref();
  }

  hasActiveDeployment(projectId: string): boolean {
    return this.deploymentsByProject.has(projectId);
  }

  getActiveDeployment(projectId: string): ActiveDeploymentTask | null {
    const entry = this.deploymentsByProject.get(projectId);
    if (!entry) return null;
    const { logParts: _lp, logBytes: _lb, truncated: _tr, ...task } = entry;
    return { ...task };
  }

  getLiveDeploymentLogs(deploymentId: string): string | null {
    const entry = this.deploymentsById.get(deploymentId);
    if (!entry) return null;
    return entry.logParts.join('');
  }

  beginDeployment(input: {
    deploymentId: string;
    projectId: string;
    projectName: string;
    branch: string;
    trigger: 'manual' | 'auto' | 'rollback';
    totalSteps: number;
  }): void {
    const existing = this.deploymentsByProject.get(input.projectId);
    if (existing) {
      throw new ConflictError(
        `A deployment is already in progress for ${input.projectName}`,
        { deploymentId: existing.deploymentId },
      );
    }
    const existingAction = this.projectActions.get(input.projectId);
    if (existingAction) {
      throw new ConflictError(
        `Cannot deploy ${input.projectName} while a ${existingAction.action} operation is in progress`,
      );
    }
    const task: InternalDeploymentTask = {
      deploymentId: input.deploymentId,
      projectId: input.projectId,
      projectName: input.projectName,
      branch: input.branch,
      trigger: input.trigger,
      step: 0,
      totalSteps: input.totalSteps,
      stepMessage: 'Preparing deployment…',
      startedAt: new Date().toISOString(),
      logParts: [],
      logBytes: 0,
      truncated: false,
    };
    this.deploymentsByProject.set(input.projectId, task);
    this.deploymentsById.set(input.deploymentId, task);
    this.emitNow();
  }

  updateDeploymentStep(
    projectId: string,
    step: number,
    totalSteps: number,
    stepMessage: string,
  ): void {
    const entry = this.deploymentsByProject.get(projectId);
    if (!entry) return;
    entry.step = step;
    entry.totalSteps = totalSteps;
    entry.stepMessage = stepMessage;
    this.emitNow();
  }

  appendDeploymentLog(projectId: string, formattedLine: string): void {
    const entry = this.deploymentsByProject.get(projectId);
    if (!entry || entry.truncated) return;
    if (entry.logBytes + formattedLine.length > MAX_LIVE_DEPLOYMENT_LOG_BYTES) {
      entry.truncated = true;
      entry.logParts.push('\n[deployment log truncated at 2 MiB]\n');
      return;
    }
    entry.logParts.push(formattedLine);
    entry.logBytes += formattedLine.length;
  }

  endDeployment(projectId: string): void {
    const entry = this.deploymentsByProject.get(projectId);
    if (!entry) return;
    this.deploymentsByProject.delete(projectId);
    this.deploymentsById.delete(entry.deploymentId);
    this.emitNow();
  }

  beginProjectAction(
    projectId: string,
    action: ProjectLifecycleTaskAction,
    runnerIds?: string[],
  ): void {
    const activeDeploy = this.deploymentsByProject.get(projectId);
    if (activeDeploy) {
      throw new ConflictError(
        'A deployment is currently in progress for this project',
        { deploymentId: activeDeploy.deploymentId },
      );
    }
    const existing = this.projectActions.get(projectId);
    if (existing) {
      throw new ConflictError(
        `Project already has a "${existing.action}" operation in progress`,
      );
    }
    this.projectActions.set(projectId, {
      projectId,
      action,
      ...(runnerIds && runnerIds.length > 0 ? { runnerIds } : {}),
      startedAt: new Date().toISOString(),
    });
    this.emitNow();
  }

  endProjectAction(projectId: string): void {
    if (!this.projectActions.delete(projectId)) return;
    this.emitNow();
  }

  beginManualExecution(input: {
    projectId: string;
    executionId: string;
    label: string;
    command: string;
    workingDirectory: string;
  }): void {
    const existing = this.manualExecutions.get(input.projectId);
    if (existing) {
      throw new ConflictError(
        `Manual execution "${existing.label}" is already running on this project`,
        { executionId: existing.executionId },
      );
    }
    this.manualExecutions.set(input.projectId, {
      ...input,
      startedAt: new Date().toISOString(),
      logs: [],
    });
    this.emitNow();
  }

  appendManualExecutionLog(
    projectId: string,
    entry: { type: LogType; message: string; timestamp: string },
  ): void {
    const active = this.manualExecutions.get(projectId);
    if (!active) return;
    active.logs.push(entry);
    if (active.logs.length > MAX_LIVE_MANUAL_LOGS) {
      active.logs.splice(0, active.logs.length - MAX_LIVE_MANUAL_LOGS);
    }
    this.emitThrottled();
  }

  finishManualExecution(projectId: string, result: ManualExecutionRunResult): void {
    this.manualExecutions.delete(projectId);
    let projectResults = this.recentManualResults.get(projectId);
    if (!projectResults) {
      projectResults = new Map();
      this.recentManualResults.set(projectId, projectResults);
    }
    if (projectResults.has(result.executionId)) {
      projectResults.delete(result.executionId);
    }
    const compactResult: ManualExecutionRunResult = {
      ...result,
      output:
        result.output.length > MAX_STORED_MANUAL_OUTPUT_CHARS
          ? `${result.output.slice(0, MAX_STORED_MANUAL_OUTPUT_CHARS)}\n[output truncated]`
          : result.output,
      logs: result.logs ? result.logs.slice(-MAX_LIVE_MANUAL_LOGS) : undefined,
    };
    projectResults.set(result.executionId, compactResult);
    while (projectResults.size > MAX_STORED_MANUAL_RESULTS_PER_PROJECT) {
      const oldestKey = projectResults.keys().next().value;
      if (oldestKey === undefined) break;
      projectResults.delete(oldestKey);
    }
    this.emitNow();
  }

  beginGroupAction(input: {
    groupId: string;
    groupName: string;
    action: 'start' | 'stop' | 'restart';
    totalCount: number;
  }): void {
    const existing = this.groupActions.get(input.groupId);
    if (existing) {
      throw new ConflictError(
        `Group "${input.groupName}" already has a ${existing.action} action in progress`,
      );
    }
    this.groupActions.set(input.groupId, {
      groupId: input.groupId,
      groupName: input.groupName,
      action: input.action,
      completedCount: 0,
      totalCount: input.totalCount,
      currentProjectId: null,
      currentProjectName: null,
      startedAt: new Date().toISOString(),
    });
    this.emitNow();
  }

  updateGroupAction(
    groupId: string,
    patch: {
      completedCount: number;
      currentProjectId: string | null;
      currentProjectName: string | null;
    },
  ): void {
    const entry = this.groupActions.get(groupId);
    if (!entry) return;
    entry.completedCount = patch.completedCount;
    entry.currentProjectId = patch.currentProjectId;
    entry.currentProjectName = patch.currentProjectName;
    this.emitNow();
  }

  endGroupAction(groupId: string): void {
    if (!this.groupActions.delete(groupId)) return;
    this.emitNow();
  }

  setSystemTask<K extends keyof ActiveSystemTasks>(key: K, running: boolean): void {
    if (this.systemTasks[key] === running) return;
    this.systemTasks[key] = running;
    this.emitNow();
  }

  isSystemTaskRunning<K extends keyof ActiveSystemTasks>(key: K): boolean {
    return this.systemTasks[key];
  }

  removeProject(projectId: string): void {
    this.recentManualResults.delete(projectId);
    const changed =
      this.projectActions.delete(projectId) || this.manualExecutions.delete(projectId);
    if (changed) this.emitNow();
  }

  reset(): void {
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    this.deploymentsByProject.clear();
    this.deploymentsById.clear();
    this.projectActions.clear();
    this.manualExecutions.clear();
    this.recentManualResults.clear();
    this.groupActions.clear();
    this.systemTasks = {
      databaseDumpRunning: false,
      maintenanceRunning: false,
      uptimeCheckRunning: false,
      tunnelSyncRunning: false,
    };
  }
}

export const taskRegistry = new TaskRegistry();
