import path from 'node:path';
import type { DeployRequest, DeploymentDto } from '@server-manager/shared';
import { actionQueue } from '../../lib/async-queue.js';
import { safeChildEnv } from '../../lib/child-env.js';
import { parseCommand } from '../../lib/command.js';
import { decryptJson, newId } from '../../lib/crypto.js';
import { AppError, ValidationError, errorMessage } from '../../lib/errors.js';
import { events } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';
import { validateLocalProjectDirectory } from '../../lib/paths.js';
import { runProcess } from '../../lib/supervisor.js';
import { taskRegistry } from '../../lib/task-registry.js';
import type { ProjectRow } from '../../db/schema.js';
import { config } from '../../config.js';
import { GitManager } from '../git/git-manager.js';
import { LogManager, cleanLogLine } from '../logs/log-manager.js';
import { ProcessManager } from '../processes/process-manager.js';
import { findProjectRow, saveDeploymentMetadata, setDesiredState } from '../projects/projects.repository.js';
import {
  parseExecutions,
  resolveExecutionCwd,
} from '../projects/executions.js';
import { parseRunners, selectRunners } from '../projects/runners.js';
import {
  backupMarkedProjectFiles,
  cleanupBackupDirectory,
  parseBackupFiles,
  restoreMarkedProjectFiles,
} from '../projects/project-files.js';
import {
  finishDeployment,
  getDeployment,
  insertDeployment,
  markDeploymentRunning,
} from './deployments.repository.js';
import { toDeploymentDto } from '../../lib/format.js';

const MAX_STORED_DEPLOYMENT_LOGS = 2 * 1024 * 1024;

export class DeploymentManager {
  constructor(
    private readonly git: GitManager,
    private readonly processes: ProcessManager,
    private readonly logs: LogManager,
  ) {}

  async deploy(projectId: string, request: DeployRequest): Promise<DeploymentDto> {
    const initialProject = await findProjectRow(projectId);
    if (!initialProject) {
      throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
    }

    const preExecutions = parseExecutions(initialProject.executions);
    const preRunners = parseRunners(initialProject.runners);
    selectRunners(preRunners, request.runnerIds, initialProject.name);
    if (initialProject.sourceType === 'local' && request.commitHash) {
      throw new ValidationError(
        'Local projects do not support deploying a Git commit. Update the folder contents directly.',
      );
    }

    const deploymentId = newId();
    const initialTrigger =
      initialProject.sourceType === 'git' && request.commitHash ? 'rollback' : 'manual';

    // Reserve active deployment slot before entering actionQueue so concurrent
    // or post-refresh duplicate requests are rejected immediately with 409.
    taskRegistry.beginDeployment({
      deploymentId,
      projectId,
      projectName: initialProject.name,
      branch: initialProject.branch,
      trigger: initialTrigger,
      totalSteps: 6 + preExecutions.length,
    });

    try {
      return await actionQueue.run(async () => {
        const project = await findProjectRow(projectId);
        if (!project) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });

        let environment: Record<string, string>;
        try {
          environment = decryptJson(project.environmentVariables);
        } catch (error) {
          throw new AppError(errorMessage(error), { statusCode: 500, code: 'env_decryption_failed' });
        }
        const secrets = Object.values(environment);
        this.logs.configureProject(project.id, environment);

        const oneShotExecutions = parseExecutions(project.executions);
        const allRunners = parseRunners(project.runners);
        const selectedRunners = selectRunners(allRunners, request.runnerIds, project.name);
        const trigger = project.sourceType === 'git' && request.commitHash ? 'rollback' : 'manual';

        await insertDeployment({
          id: deploymentId,
          projectId,
          branch: project.branch,
          trigger,
          options: {
            commitHash: request.commitHash ?? null,
            force: project.sourceType === 'git' ? (request.force ?? false) : false,
            preserveEnv: request.preserveEnv ?? false,
            runnerIds: selectedRunners.map((r) => r.id),
          },
        });
        await markDeploymentRunning(deploymentId);
        const start = new Date();
        const logParts: string[] = [];
        let logBytes = 0;
        let truncated = false;
        const currentDeployment = await getDeployment(deploymentId);
        if (currentDeployment) {
          events.emit('deploymentChanged', toDeploymentDto(currentDeployment, project.name));
        }

        const append = async (
          stream: 'stdout' | 'stderr' | 'system',
          rawMessage: string,
        ): Promise<void> => {
          const rawLines = rawMessage.split(/\r?\n/);
          for (const rawLine of rawLines) {
            const message = cleanLogLine(rawLine, secrets);
            if (!message || message.trim().length === 0) continue;
            const timestamp = new Date();
            const isoTs = timestamp.toISOString();
            const formatted = `[${isoTs}] [${stream}] ${message}\n`;
            if (!truncated) {
              if (logBytes + formatted.length > MAX_STORED_DEPLOYMENT_LOGS) {
                truncated = true;
                logParts.push('\n[deployment log truncated at 2 MiB]\n');
              } else {
                logParts.push(formatted);
                logBytes += formatted.length;
              }
            }
            taskRegistry.appendDeploymentLog(projectId, formatted);
            events.emit('deploymentLog', {
              projectId,
              deploymentId,
              stream,
              message,
              timestamp: isoTs,
            });
          }
        };

        const logStreamer = lineBuffer((stream, line) => {
          void append(stream, line);
        });

        // 3 source-preparation steps + one per non-runner execution + stop/start/record.
        const totalSteps = 6 + oneShotExecutions.length;
        let stepNumber = 0;
        const nextStep = async (message: string): Promise<void> => {
          stepNumber += 1;
          taskRegistry.updateDeploymentStep(projectId, stepNumber, totalSteps, message);
          await append('system', `Step ${stepNumber}/${totalSteps}: ${message}`);
        };

        const backupDir = request.preserveEnv
          ? path.join(config.tmpDir, `deploy-backup-${deploymentId}`)
          : null;
        let backedUpFiles: string[] = [];
        const restoreBackedUpFiles = async (message: string): Promise<void> => {
          if (!backupDir) return;
          if (backedUpFiles.length === 0) {
            await cleanupBackupDirectory(backupDir);
            return;
          }
          const filesToRestore = backedUpFiles;
          await restoreMarkedProjectFiles(project.installDirectory, backupDir, filesToRestore);
          backedUpFiles = [];
          await append('system', `${message} (${filesToRestore.join(', ')})`);
        };

        try {
          await append('system', `Deployment ${deploymentId} started for ${project.name}.`);
          await this.logs.recordSystem(
            project.id,
            null,
            `Deployment ${deploymentId.slice(0, 8)} started (${trigger}, branch ${project.branch}).`,
          );
          if (backupDir) {
            const markedFiles = parseBackupFiles(project.backupFiles);
            if (markedFiles.length === 0) {
              await append('system', 'No files are marked for backup before deploy.');
            } else {
              const result = await backupMarkedProjectFiles(
                project.installDirectory,
                backupDir,
                markedFiles,
              );
              backedUpFiles = result.backedUp;
              if (result.backedUp.length > 0) {
                await append(
                  'system',
                  `Backed up ${result.backedUp.length} marked file(s) before checkout: ${result.backedUp.join(', ')}`,
                );
              }
              if (result.missing.length > 0) {
                await append(
                  'system',
                  `Skipped missing marked file(s): ${result.missing.join(', ')}`,
                );
              }
            }
          }
          const directory = project.installDirectory;
          let commit: { hash: string | null; message: string | null };

          if (project.sourceType === 'local') {
            if (request.commitHash) {
              throw new ValidationError(
                'Local projects do not support deploying a Git commit. Update the folder contents directly.',
              );
            }
            await nextStep('local project source selected…');
            await nextStep(`validating local directory: ${directory}`);
            await validateLocalProjectDirectory(directory);
            await nextStep('local folder: clone, fetch, and checkout are skipped.');
            commit = { hash: null, message: null };
            if (await this.git.isRepository(directory)) {
              const localGit = await this.git.currentCommit(directory).catch(() => null);
              if (localGit) {
                commit = { hash: localGit.hash, message: localGit.message };
                await append(
                  'system',
                  `Local Git checkout detected at ${localGit.hash.slice(0, 8)}: ${localGit.message} (read-only metadata; not pulled).`,
                );
              }
            }
          } else {
            await nextStep('checking repository…');
            await this.git.clone({
              repositoryUrl: project.repositoryUrl,
              branch: project.branch,
              installDirectory: directory,
              log: (stream, message) => {
                void append(stream, message);
              },
            });

            await nextStep('fetching latest Git changes…');
            await nextStep('checking out selected revision…');
            commit = await this.git.deployCheckout({
              directory,
              branch: project.branch,
              commitHash: request.commitHash,
              force: request.force,
              log: (stream, message) => {
                void append(stream, message);
              },
            });
          }

          await restoreBackedUpFiles('Restored marked backup file(s) after checkout and cleaned up backups.');

          for (const [index, execution] of oneShotExecutions.entries()) {
            await nextStep(
              `execution ${index + 1}/${oneShotExecutions.length} "${execution.label}": ${execution.command}${
                execution.workingDirectory ? ` (in ${execution.workingDirectory})` : ''
              }`,
            );
            await this.runProjectCommand(
              project,
              execution.command,
              environment,
              logStreamer,
              execution.workingDirectory,
            );
          }

          await nextStep('stopping current runner processes if necessary…');
          await this.processes.stopForDeploy(project, 'Stopping current runners for deployment…');

          await nextStep(
            `starting ${selectedRunners.length} runner(s): ${selectedRunners.map((r) => r.label).join(', ')}`,
          );
          await setDesiredState(project.id, 'running');
          const startOutcome = await this.processes.start(
            project.id,
            selectedRunners.map((r) => r.id),
          );
          const failedRunners = startOutcome.results.filter((r) => r.status === 'error');
          if (failedRunners.length > 0) {
            for (const failed of failedRunners) {
              await append(
                'stderr',
                `Runner "${failed.label}" failed to start: ${failed.error ?? 'unknown error'}`,
              );
            }
            if (failedRunners.length === startOutcome.results.length) {
              throw new AppError(
                `All selected runners failed to start: ${failedRunners.map((f) => f.label).join(', ')}`,
                { statusCode: 500, code: 'runners_start_failed' },
              );
            }
          }

          await nextStep('saving deployment metadata…');
          const completed = new Date();
          const durationSecs = ((completed.getTime() - start.getTime()) / 1000).toFixed(1);
          await append('system', `Deployment succeeded in ${durationSecs}s.`);
          await this.logs.recordSystem(
            project.id,
            null,
            `Deployment ${deploymentId.slice(0, 8)} succeeded in ${durationSecs}s${
              commit.hash ? ` (${commit.hash.slice(0, 8)})` : ''
            }.`,
          );
          await saveDeploymentMetadata(project.id, {
            lastCommitHash: commit.hash,
            lastCommitMessage: commit.message,
            lastDeployedAt: completed,
          });
          await finishDeployment(deploymentId, {
            status: 'success',
            deploymentLogs: logParts.join('').slice(0, MAX_STORED_DEPLOYMENT_LOGS),
            error: null,
            commitHash: commit.hash,
            commitMessage: commit.message,
            completedAt: completed,
          });
          const finished = await getDeployment(deploymentId);
          if (finished) {
            events.emit('deploymentChanged', toDeploymentDto(finished, project.name));
          }
          events.emit('projectChanged', project.id);
          return toDeploymentDto(finished ?? currentDeployment!, project.name);
        } catch (error) {
          if (backupDir && backedUpFiles.length > 0) {
            const filesToRestore = backedUpFiles;
            try {
              await restoreMarkedProjectFiles(project.installDirectory, backupDir, filesToRestore);
              backedUpFiles = [];
              await append(
                'system',
                `Restored marked backup file(s) after failed deployment and cleaned up backups (${filesToRestore.join(', ')}).`,
              );
            } catch (restoreError) {
              await append(
                'stderr',
                `Could not restore backed-up file(s). Backups kept at ${backupDir}: ${errorMessage(restoreError)}`,
              );
            }
          } else if (backupDir) {
            await cleanupBackupDirectory(backupDir);
          }
          const message = cleanLogLine(errorMessage(error), secrets);
          await append('stderr', `Deployment failed: ${message}`);
          const completed = new Date();
          const current = await this.git
            .currentCommit(project.installDirectory)
            .catch(() => ({ hash: null, message: null, branch: project.branch }));
          await finishDeployment(deploymentId, {
            status: 'failed',
            deploymentLogs: logParts.join('').slice(0, MAX_STORED_DEPLOYMENT_LOGS),
            error: message,
            commitHash: current.hash,
            commitMessage: current.message,
            completedAt: completed,
          });
          const finished = await getDeployment(deploymentId);
          if (finished) {
            events.emit('deploymentChanged', toDeploymentDto(finished, project.name));
          }
          await this.logs.recordSystem(project.id, null, `Deployment failed: ${message}`);
          events.emit('notification', {
            level: 'error',
            message: `Deployment of ${project.name} failed: ${message}`,
          });
          logger.error({ err: error, projectId }, 'deployment failed');
          throw new AppError(`Deployment failed: ${message}`, {
            statusCode: error instanceof AppError ? error.statusCode : 500,
            code: 'deployment_failed',
            details: { deploymentId },
          });
        } finally {
          logStreamer.flush();
        }
      });
    } finally {
      taskRegistry.endDeployment(projectId);
    }
  }

  private async runProjectCommand(
    project: ProjectRow,
    rawCommand: string,
    environment: Record<string, string>,
    log: ReturnType<typeof lineBuffer>,
    workingDirectory = '',
  ): Promise<void> {
    const parsed = parseCommand(rawCommand, 'Project command');
    const cwd = await resolveExecutionCwd(project.installDirectory, workingDirectory);
    const env = safeChildEnv({
      ...environment,
      SERVER_MANAGER_PROJECT_ID: project.id,
      // Do not force NODE_ENV here: npm treats NODE_ENV=production as
      // --omit=dev, which would hide build tools such as tsc/vite.
    });
    try {
      await runProcess(parsed.file, parsed.args, {
        cwd,
        env,
        timeoutMs: config.commandTimeoutMs,
        maxOutputBytes: 2 * 1024 * 1024,
        onStdout: (chunk) => log.push('stdout', chunk),
        onStderr: (chunk) => log.push('stderr', chunk),
      });
    } catch (error) {
      throw new AppError(
        `Command "${parsed.raw}" failed: ${errorMessage(error)}`,
        { statusCode: 500, code: 'project_command_failed' },
      );
    }
  }
}

/**
 * Split arbitrary process chunks into lines while keeping one closure for the
 * whole deployment. Trailing partial output is flushed in the deployment
 * finally block.
 */
function lineBuffer(emit: (stream: 'stdout' | 'stderr', line: string) => void) {
  const buffers: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };
  return {
    push(stream: 'stdout' | 'stderr', chunk: string) {
      const parts = (buffers[stream] + chunk).split('\n');
      buffers[stream] = parts.pop() ?? '';
      for (const line of parts) {
        if (line.trim()) emit(stream, line.replace(/\r$/, ''));
      }
    },
    flush() {
      for (const stream of ['stdout', 'stderr'] as const) {
        if (buffers[stream].trim()) emit(stream, buffers[stream].replace(/\r$/, ''));
        buffers[stream] = '';
      }
    },
  };
}
