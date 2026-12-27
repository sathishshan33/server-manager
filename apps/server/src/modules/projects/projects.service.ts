import { lstat, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type {
  LogType,
  ManualExecutionRunResult,
  ProjectCreateInput,
  ProjectDto,
  ProjectReadmeResponse,
  ProjectRunnerActionItemResult,
  ProjectSourceType,
  ProjectStartResult,
  ProjectUpdateInput,
  RestartPolicy,
} from '@server-manager/shared';
import { actionQueue } from '../../lib/async-queue.js';
import { safeChildEnv } from '../../lib/child-env.js';
import { parseCommand } from '../../lib/command.js';
import { config } from '../../config.js';
import {
  decryptJson,
  encryptJson,
  mergeMaskedEnvironment,
  newId,
  validateEnvironmentVariables,
} from '../../lib/crypto.js';
import { AppError, ConflictError, NotFoundError, ValidationError, errorMessage } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import {
  assertSafeLocalDeletion,
  normalizeBranch,
  normalizePort,
  validateLocalProjectDirectory,
  validateProjectDirectory,
} from '../../lib/paths.js';
import { runProcess } from '../../lib/supervisor.js';
import { taskRegistry } from '../../lib/task-registry.js';
import type { ProjectRow } from '../../db/schema.js';
import { validateRepositoryUrl } from '../git/git-manager.js';
import { LogManager, cleanLogLine } from '../logs/log-manager.js';
import { ProcessManager } from '../processes/process-manager.js';
import type { SettingsService } from '../settings/settings.service.js';
import {
  normalizeExecutions,
  normalizeManualExecutions,
  parseExecutions,
  parseManualExecutions,
  resolveExecutionCwd,
  serializeExecutions,
  serializeManualExecutions,
} from './executions.js';
import {
  normalizeRunners,
  parseRunners,
  serializeRunners,
} from './runners.js';
import {
  detectDependencyCycle,
  normalizeDependencies,
  parseDependencies,
  serializeDependencies,
} from './dependencies.js';
import { readProjectReadme } from './readme.js';
import {
  normalizeProjectRelativeFilePath,
  parseBackupFiles,
  serializeBackupFiles,
} from './project-files.js';
import {
  deleteProjectRow,
  findProjectByDirectory,
  findProjectByName,
  findProjectBySlug,
  findProjectRow,
  insertProject,
  listProjectRows,
  nextProjectSortOrder,
  reorderProjectRows,
  setDesiredState,
  updateProjectRow,
} from './projects.repository.js';

const RESTART_POLICIES: RestartPolicy[] = ['always', 'on-failure', 'never'];
const SOURCE_TYPES: ProjectSourceType[] = ['git', 'local'];

export class ProjectsService {
  private envMaskCache = new Map<
    string,
    { raw: string; masked: Record<string, string> }
  >();

  constructor(
    private readonly processes: ProcessManager,
    private readonly logs: LogManager,
    private readonly settings: SettingsService,
  ) {}

  async list(): Promise<ProjectDto[]> {
    const rows = await listProjectRows();
    return rows.map((row) => this.toDto(row));
  }

  async get(id: string): Promise<ProjectDto> {
    const row = await findProjectRow(id);
    if (!row) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
    return this.toDto(row);
  }

  async getRow(id: string): Promise<ProjectRow> {
    const row = await findProjectRow(id);
    if (!row) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
    return row;
  }

  async readReadme(id: string): Promise<ProjectReadmeResponse> {
    const row = await this.getRow(id);
    return readProjectReadme(row.installDirectory);
  }

  async setBackupFile(id: string, filePath: string, enabled: boolean): Promise<ProjectDto> {
    const row = await this.getRow(id);
    const normalized = normalizeProjectRelativeFilePath(filePath);
    const current = new Set(parseBackupFiles(row.backupFiles));
    if (enabled) {
      current.add(normalized);
    } else {
      current.delete(normalized);
    }
    const updated = await updateProjectRow(id, {
      backupFiles: serializeBackupFiles(Array.from(current)),
    });
    if (!updated) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
    return this.toDto(updated);
  }

  /**
   * Persist a complete manual ordering. The payload must describe every project
   * exactly once so a stale client can never silently drop or duplicate rows.
   */
  async reorder(ids: string[]): Promise<ProjectDto[]> {
    const rows = await listProjectRows();
    if (ids.length !== rows.length) {
      throw new ConflictError('Project list changed while sorting. Refresh and try again.');
    }
    if (new Set(ids).size !== ids.length) {
      throw new ValidationError('Project order contains duplicate entries');
    }
    const knownIds = new Set(rows.map((row) => row.id));
    if (ids.some((id) => !knownIds.has(id))) {
      throw new ValidationError('Project order contains an unknown project');
    }
    await reorderProjectRows(ids);
    return this.list();
  }

  async create(input: ProjectCreateInput): Promise<ProjectDto> {
    const name = validateName(input.name);
    if (await findProjectByName(name)) {
      throw new ConflictError(`A project named "${name}" already exists`);
    }
    const sourceType = input.sourceType ?? 'git';
    if (!SOURCE_TYPES.includes(sourceType)) {
      throw new ValidationError('Unsupported project source type');
    }
    const isLocal = sourceType === 'local';
    const repositoryUrl = isLocal
      ? ''
      : validateRepositoryUrl(input.repositoryUrl ?? '');
    const requestedDirectory = input.installDirectory?.trim() ?? '';
    const directory = isLocal
      ? await validateLocalProjectDirectory(requestedDirectory, { restrictToHome: true })
      : requestedDirectory
        ? await validateProjectDirectory(requestedDirectory)
        : await defaultGitProjectDirectory(name, repositoryUrl);
    if (await findProjectByDirectory(directory)) {
      throw new ConflictError(`Another project already uses ${directory}`);
    }
    const branch = isLocal ? 'local' : normalizeBranch(input.branch || 'main');
    const executions = normalizeExecutions(input.executions);
    const runners = normalizeRunners(input.runners);
    const manualExecutions = normalizeManualExecutions(input.manualExecutions);
    const dependencies = await this.validateProjectDependencies(
      normalizeDependencies(input.dependencies),
    );
    const environment = validateEnvironmentVariables(input.environmentVariables);
    const port = normalizePort(input.port);
    const restartPolicy = input.restartPolicy ?? 'on-failure';
    if (!RESTART_POLICIES.includes(restartPolicy)) {
      throw new ValidationError('Invalid restart policy');
    }
    const id = newId();
    const slug = await uniqueSlug(name);
    const now = new Date();
    await insertProject({
      id,
      name,
      slug,
      repositoryUrl,
      branch,
      installDirectory: directory,
      sourceType,
      executions: serializeExecutions(executions),
      runners: serializeRunners(runners),
      manualExecutions: serializeManualExecutions(manualExecutions),
      dependencies: serializeDependencies(dependencies),
      backupFiles: '[]',
      environmentVariables: encryptJson(environment),
      port,
      desiredState: 'stopped',
      restartPolicy,
      maxRestarts: clamp(input.maxRestarts ?? 5, 0, 100),
      restartDelayMs: clamp(input.restartDelayMs ?? 2_000, 0, 300_000),
      stopTimeoutMs: clamp(
        input.stopTimeoutMs ?? this.settings.get().defaultStopTimeoutMs,
        500,
        120_000,
      ),
      sortOrder: await nextProjectSortOrder(),
      createdAt: now,
      updatedAt: now,
    });
    this.logs.configureProject(id, environment);
    const row = await findProjectRow(id);
    if (!row) throw new AppError('Project could not be created');
    logger.info({ projectId: id, name }, 'project registered');
    return this.toDto(row);
  }

  async update(id: string, input: ProjectUpdateInput): Promise<ProjectDto> {
    const existing = await this.getRow(id);
    if (input.name !== undefined) {
      const name = validateName(input.name);
      const duplicate = await findProjectByName(name);
      if (duplicate && duplicate.id !== id) {
        throw new ConflictError(`A project named "${name}" already exists`);
      }
    }
    const directory =
      input.installDirectory !== undefined
        ? existing.sourceType === 'local'
          ? await validateLocalProjectDirectory(input.installDirectory, {
              restrictToHome: input.installDirectory !== existing.installDirectory,
            })
          : await validateProjectDirectory(input.installDirectory)
        : existing.installDirectory;
    if (directory !== existing.installDirectory) {
      const runtime = this.processes.getRuntime(id);
      if (runtime.status === 'running' || runtime.status === 'starting') {
        throw new ConflictError('Stop the application before changing its installation directory');
      }
      const duplicate = await findProjectByDirectory(directory);
      if (duplicate && duplicate.id !== id) {
        throw new ConflictError(`Another project already uses ${directory}`);
      }
    }
    if (existing.sourceType === 'git' && input.repositoryUrl !== undefined) {
      validateRepositoryUrl(input.repositoryUrl);
    }
    if (existing.sourceType === 'git' && input.branch !== undefined) {
      normalizeBranch(input.branch);
    }
    const executions =
      input.executions !== undefined ? normalizeExecutions(input.executions) : undefined;
    const runners =
      input.runners !== undefined ? normalizeRunners(input.runners) : undefined;
    const manualExecutions =
      input.manualExecutions !== undefined
        ? normalizeManualExecutions(input.manualExecutions)
        : undefined;
    const dependencies =
      input.dependencies !== undefined
        ? await this.validateProjectDependencies(
            normalizeDependencies(input.dependencies, id),
            id,
          )
        : undefined;
    if (input.restartPolicy !== undefined && !RESTART_POLICIES.includes(input.restartPolicy)) {
      throw new ValidationError('Invalid restart policy');
    }
    if (input.environmentVariables !== undefined) {
      const previous = this.safeEnvironment(existing);
      validateEnvironmentVariables(
        mergeMaskedEnvironment(previous, input.environmentVariables),
      );
      this.logs.configureProject(
        id,
        mergeMaskedEnvironment(previous, input.environmentVariables),
      );
    }

    const patch: Partial<typeof existing> = {};
    if (input.name !== undefined) patch.name = validateName(input.name);
    if (existing.sourceType === 'git' && input.repositoryUrl !== undefined) {
      patch.repositoryUrl = validateRepositoryUrl(input.repositoryUrl);
    }
    if (existing.sourceType === 'git' && input.branch !== undefined) {
      patch.branch = normalizeBranch(input.branch);
    }
    if (input.installDirectory !== undefined) patch.installDirectory = directory;
    if (executions !== undefined) patch.executions = serializeExecutions(executions);
    if (runners !== undefined) patch.runners = serializeRunners(runners);
    if (manualExecutions !== undefined) {
      patch.manualExecutions = serializeManualExecutions(manualExecutions);
    }
    if (dependencies !== undefined) patch.dependencies = serializeDependencies(dependencies);
    if (input.environmentVariables !== undefined) {
      patch.environmentVariables = encryptJson(
        mergeMaskedEnvironment(this.safeEnvironment(existing), input.environmentVariables),
      );
    }
    if (input.port !== undefined) patch.port = normalizePort(input.port);
    if (input.restartPolicy !== undefined) patch.restartPolicy = input.restartPolicy;
    if (input.maxRestarts !== undefined) patch.maxRestarts = clamp(input.maxRestarts, 0, 100);
    if (input.restartDelayMs !== undefined)
      patch.restartDelayMs = clamp(input.restartDelayMs, 0, 300_000);
    if (input.stopTimeoutMs !== undefined)
      patch.stopTimeoutMs = clamp(input.stopTimeoutMs, 500, 120_000);
    const row = await updateProjectRow(id, patch);
    if (!row) throw new AppError('Project not found', { statusCode: 404, code: 'not_found' });
    this.processes.syncProjectConfig(row);
    return this.toDto(row);
  }

  async start(id: string, runnerIds?: string[]): Promise<ProjectStartResult> {
    await this.getRow(id);
    taskRegistry.beginProjectAction(id, 'start', runnerIds);
    try {
      const { results } = await this.processes.start(id, runnerIds);
      const project = await this.get(id);
      return { project, results };
    } finally {
      taskRegistry.endProjectAction(id);
    }
  }

  async stop(id: string, runnerIds?: string[]): Promise<ProjectDto> {
    await this.getRow(id);
    taskRegistry.beginProjectAction(id, 'stop', runnerIds);
    try {
      await this.processes.stop(id, runnerIds ? { runnerIds } : undefined);
      return await this.get(id);
    } finally {
      taskRegistry.endProjectAction(id);
    }
  }

  async restart(id: string, runnerIds?: string[]): Promise<{
    project: ProjectDto;
    results: ProjectRunnerActionItemResult[];
  }> {
    await this.getRow(id);
    taskRegistry.beginProjectAction(id, 'restart', runnerIds);
    try {
      const { results } = await this.processes.restart(id, runnerIds);
      const project = await this.get(id);
      return { project, results };
    } finally {
      taskRegistry.endProjectAction(id);
    }
  }

  async deleteProcess(id: string, runnerIds?: string[]): Promise<ProjectDto> {
    await this.getRow(id);
    taskRegistry.beginProjectAction(id, 'deleteProcess', runnerIds);
    try {
      await this.processes.killProcess(id, runnerIds);
      return await this.get(id);
    } finally {
      taskRegistry.endProjectAction(id);
    }
  }

  async runManualExecution(
    projectId: string,
    executionId: string,
  ): Promise<ManualExecutionRunResult> {
    const project = await this.getRow(projectId);
    const manualExecutions = parseManualExecutions(project.manualExecutions);
    const execution = manualExecutions.find((entry) => entry.id === executionId);
    if (!execution) {
      throw new NotFoundError('Manual execution not found');
    }

    let environment: Record<string, string>;
    try {
      environment = decryptJson(project.environmentVariables);
    } catch (error) {
      throw new AppError(errorMessage(error), {
        statusCode: 500,
        code: 'env_decryption_failed',
      });
    }
    const secrets = Object.values(environment);
    this.logs.configureProject(project.id, environment);

    const parsed = parseCommand(execution.command, `Manual execution "${execution.label}"`);
    const cwd = await resolveExecutionCwd(project.installDirectory, execution.workingDirectory);
    const env = safeChildEnv({
      ...environment,
      SERVER_MANAGER_PROJECT_ID: project.id,
    });

    taskRegistry.beginManualExecution({
      projectId: project.id,
      executionId: execution.id,
      label: execution.label,
      command: execution.command,
      workingDirectory: execution.workingDirectory,
    });

    const startedAt = new Date();
    const outputChunks: string[] = [];
    const typedLogs: Array<{ type: LogType; message: string; timestamp: string }> = [];
    let outputBytes = 0;
    const maxOutputBytes = 256 * 1024;
    let truncated = false;
    const lineBuffers: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };

    const recordLine = (type: LogType, rawLine: string) => {
      const cleaned = cleanLogLine(rawLine, secrets);
      if (!cleaned || cleaned.trim().length === 0) return;
      const timestamp = new Date().toISOString();
      if (typedLogs.length < 1_000) {
        typedLogs.push({ type, message: cleaned, timestamp });
      }
      taskRegistry.appendManualExecutionLog(project.id, {
        type,
        message: cleaned,
        timestamp,
      });
      if (type === 'stdout' || type === 'stderr') {
        this.logs.recordOutput(project.id, type, cleaned, {
          id: null,
          label: `manual:${execution.label}`,
        });
        if (outputBytes < maxOutputBytes) {
          const lineWithNewline = `${cleaned}\n`;
          outputChunks.push(lineWithNewline);
          outputBytes += lineWithNewline.length;
        } else if (!truncated) {
          truncated = true;
          outputChunks.push('[output truncated at 256 KiB]\n');
        }
      }
    };

    const pushStream = (stream: 'stdout' | 'stderr', chunk: string) => {
      const parts = (lineBuffers[stream] + chunk).split('\n');
      lineBuffers[stream] = parts.pop() ?? '';
      for (const line of parts) {
        recordLine(stream, line);
      }
    };

    const flushStreams = () => {
      for (const stream of ['stdout', 'stderr'] as const) {
        if (lineBuffers[stream].trim()) {
          recordLine(stream, lineBuffers[stream]);
        }
        lineBuffers[stream] = '';
      }
    };

    const startMsg = `Running manual execution "${execution.label}": ${execution.command}${
      execution.workingDirectory ? ` (in ${execution.workingDirectory})` : ''
    }`;
    recordLine('system', startMsg);
    await this.logs.recordSystem(project.id, null, startMsg);

    try {
      const result = await runProcess(parsed.file, parsed.args, {
        cwd,
        env,
        timeoutMs: config.commandTimeoutMs,
        maxOutputBytes: 2 * 1024 * 1024,
        allowFailure: true,
        onStdout: (chunk) => pushStream('stdout', chunk),
        onStderr: (chunk) => pushStream('stderr', chunk),
      });
      flushStreams();
      const completedAt = new Date();
      const durationMs = completedAt.getTime() - startedAt.getTime();
      const succeeded = result.code === 0 && !result.signal;
      if (succeeded) {
        const doneMsg = `Manual execution "${execution.label}" finished successfully in ${(durationMs / 1000).toFixed(1)}s.`;
        recordLine('system', doneMsg);
        await this.logs.recordSystem(project.id, null, doneMsg);
      } else {
        const reason = result.signal
          ? `terminated by ${result.signal}`
          : `exited with code ${result.code ?? 'unknown'}`;
        const failMsg = `Manual execution "${execution.label}" failed after ${(durationMs / 1000).toFixed(1)}s (${reason}).`;
        recordLine('stderr', failMsg);
        await this.logs.recordSystem(project.id, null, failMsg);
      }
      const runResult: ManualExecutionRunResult = {
        executionId: execution.id,
        label: execution.label,
        command: execution.command,
        workingDirectory: execution.workingDirectory,
        status: succeeded ? 'success' : 'failed',
        exitCode: result.code,
        durationMs,
        output: outputChunks.join('').trimEnd(),
        logs: typedLogs,
        error: succeeded
          ? null
          : result.signal
            ? `Process terminated by ${result.signal}`
            : `Process exited with code ${result.code ?? 'unknown'}`,
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
      };
      taskRegistry.finishManualExecution(project.id, runResult);
      return runResult;
    } catch (error) {
      flushStreams();
      const completedAt = new Date();
      const durationMs = completedAt.getTime() - startedAt.getTime();
      const message = cleanLogLine(errorMessage(error), secrets);
      const failMsg = `Manual execution "${execution.label}" failed after ${(durationMs / 1000).toFixed(1)}s: ${message}`;
      recordLine('stderr', failMsg);
      await this.logs.recordSystem(project.id, null, failMsg);
      const runResult: ManualExecutionRunResult = {
        executionId: execution.id,
        label: execution.label,
        command: execution.command,
        workingDirectory: execution.workingDirectory,
        status: 'failed',
        exitCode: null,
        durationMs,
        output: outputChunks.join('').trimEnd(),
        logs: typedLogs,
        error: message,
        startedAt: startedAt.toISOString(),
        completedAt: completedAt.toISOString(),
      };
      taskRegistry.finishManualExecution(project.id, runResult);
      return runResult;
    }
  }

  async deleteProject(
    id: string,
    options: { deleteDirectory: boolean; confirmName?: string },
  ): Promise<void> {
    const existing = await this.getRow(id);
    if (options.deleteDirectory && options.confirmName !== existing.name) {
      throw new ValidationError(
        'To delete the installation directory, type the exact project name as confirmation.',
      );
    }
    taskRegistry.beginProjectAction(id, 'deleteProject');
    try {
      await actionQueue.run(async () => {
        const project = await this.getRow(id);
        if (options.deleteDirectory && options.confirmName !== project.name) {
          throw new ValidationError(
            'To delete the installation directory, type the exact project name as confirmation.',
          );
        }

        await this.processes.stop(id).catch(async (error: unknown) => {
          const runtime = this.processes.getRuntime(id);
          if (runtime.status === 'running' || runtime.status === 'starting') throw error;
          logger.warn({ err: error, projectId: id }, 'process already stopped during project deletion');
        });
        await setDesiredState(id, 'stopped');

        if (options.deleteDirectory) {
          const directory =
            project.sourceType === 'local'
              ? await validateLocalProjectDirectory(project.installDirectory)
              : await validateProjectDirectory(project.installDirectory);
          if (project.sourceType === 'local') await assertSafeLocalDeletion(directory);
          const info = await lstat(directory).catch(() => null);
          if (info) {
            if (info.isSymbolicLink()) {
              throw new AppError(
                'Refusing to recursively delete a symlinked installation directory',
                {
                  statusCode: 409,
                  code: 'directory_is_symlink',
                },
              );
            }
            await rm(directory, { recursive: true, force: false });
            logger.warn({ projectId: id, directory }, 'deleted project installation directory');
          }
        }

        await deleteProjectRow(id);
        this.processes.removeProject(id);
        this.envMaskCache.delete(id);
        taskRegistry.removeProject(id);
        await this.logs.removeProjectLogs(id);
        this.logs.removeProject(id);
        logger.info({ projectId: id, name: project.name }, 'project removed');
      });
    } finally {
      taskRegistry.endProjectAction(id);
    }
  }

  toDto(row: ProjectRow): ProjectDto {
    const runtime = this.processes.getRuntime(row.id);
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      sourceType: row.sourceType,
      repositoryUrl: row.repositoryUrl,
      branch: row.branch,
      installDirectory: row.installDirectory,
      executions: parseExecutions(row.executions),
      runners: parseRunners(row.runners),
      manualExecutions: parseManualExecutions(row.manualExecutions),
      dependencies: parseDependencies(row.dependencies),
      backupFiles: parseBackupFiles(row.backupFiles),
      environmentVariables: this.maskedEnvironment(row),
      port: row.port,
      desiredState: row.desiredState,
      restartPolicy: row.restartPolicy,
      maxRestarts: row.maxRestarts,
      restartDelayMs: row.restartDelayMs,
      stopTimeoutMs: row.stopTimeoutMs,
      sortOrder: row.sortOrder,
      lastCommitHash: row.lastCommitHash,
      lastCommitMessage: row.lastCommitMessage,
      lastDeployedAt: row.lastDeployedAt ? row.lastDeployedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      runtime,
    };
  }

  private async validateProjectDependencies(
    dependencies: ReturnType<typeof normalizeDependencies>,
    selfProjectId?: string,
  ) {
    const projectDeps = dependencies.filter((dep) => dep.kind === 'project');
    if (projectDeps.length === 0) return dependencies;

    const allRows = await listProjectRows();
    const byId = new Map(allRows.map((row) => [row.id, row]));

    for (const dep of projectDeps) {
      const target = byId.get(dep.target);
      if (!target) {
        throw new ValidationError(`Referenced dependency project "${dep.label || dep.target}" does not exist`);
      }
      if (!dep.label) {
        dep.label = target.name;
      }
    }

    if (selfProjectId) {
      const cycle = detectDependencyCycle(
        selfProjectId,
        projectDeps.map((dep) => dep.target),
        allRows,
      );
      if (cycle) {
        throw new ValidationError(`Dependency cycle detected: ${cycle.join(' -> ')}`);
      }
    }

    return dependencies;
  }

  private safeEnvironment(row: ProjectRow): Record<string, string> {
    try {
      return decryptJson(row.environmentVariables);
    } catch (error) {
      logger.error({ err: error, projectId: row.id }, 'could not decrypt project environment');
      return {};
    }
  }

  private maskedEnvironment(row: ProjectRow): Record<string, string> {
    const cached = this.envMaskCache.get(row.id);
    if (cached && cached.raw === row.environmentVariables) {
      return cached.masked;
    }
    const masked = Object.fromEntries(
      Object.keys(this.safeEnvironment(row)).map((key) => [key, '••••••••']),
    );
    this.envMaskCache.set(row.id, { raw: row.environmentVariables, masked });
    return masked;
  }
}

function validateName(input: string): string {
  const name = input.trim();
  if (name.length < 2 || name.length > 80) {
    throw new ValidationError('Project name must be between 2 and 80 characters');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(name)) {
    throw new ValidationError(
      'Project name may contain letters, numbers, spaces, dots, underscores and hyphens',
    );
  }
  return name;
}

async function uniqueSlug(name: string): Promise<string> {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120) || `project-${newId().slice(0, 8)}`;
  let slug = base;
  let counter = 2;
  while (true) {
    const existing = await findProjectBySlug(slug);
    if (!existing) return slug;
    slug = `${base}-${counter}`;
    counter += 1;
  }
}

export function repositoryFolderName(repositoryUrl: string): string {
  let value = repositoryUrl.trim().replace(/\/+$/, '');
  if (value.startsWith('file://')) value = value.slice('file://'.length);
  const scpLike = /^[^@]+@[^:]+:(.+)$/.exec(value);
  if (scpLike?.[1]) {
    value = scpLike[1];
  } else {
    try {
      value = new URL(value).pathname;
    } catch {
      // Local filesystem paths are allowed when local repositories are enabled.
    }
  }
  const segment = value.split(/[\\/]/).filter(Boolean).pop() ?? '';
  return segment.replace(/\.git$/i, '');
}

async function defaultGitProjectDirectory(
  projectName: string,
  repositoryUrl: string,
): Promise<string> {
  const rawName = repositoryFolderName(repositoryUrl) || projectName;
  const folder =
    rawName
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 100) || 'project';
  const root = path.resolve(config.projectsRoot);

  for (let attempt = 1; attempt <= 50; attempt += 1) {
    const candidate = path.join(root, attempt === 1 ? folder : `${folder}-${attempt}`);
    if (await stat(candidate).catch(() => null)) continue;
    const valid = await validateProjectDirectory(candidate).catch(() => null);
    if (!valid) continue;
    if (await findProjectByDirectory(valid)) continue;
    return valid;
  }

  throw new ValidationError(
    'Could not allocate an automatic installation directory. Enter one manually.',
  );
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}
