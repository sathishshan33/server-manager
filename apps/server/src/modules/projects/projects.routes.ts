import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ProjectUpdateInput } from '@server-manager/shared';
import { parseInput, parseLogTypes } from '../../lib/http.js';
import { AppError, NotFoundError, UnauthorizedError } from '../../lib/errors.js';
import { toDeploymentDto } from '../../lib/format.js';
import { taskRegistry } from '../../lib/task-registry.js';
import { isSecureTransport } from '../../lib/transport.js';
import { exportProjectLogs, queryProjectLogs } from '../logs/log-files.js';
import { listSystemdUnits } from './dependencies.js';
import { listDirectories, listSubdirectories } from './directories.js';
import { config } from '../../config.js';
import { readProjectEnv, writeProjectEnv } from './project-env.js';
import {
  listProjectFiles,
  MAX_PROJECT_FILE_BYTES,
  parseBackupFiles,
  readProjectFile,
  writeProjectFile,
} from './project-files.js';
import { ProjectFilesTwoFactorService } from './project-files-2fa.service.js';
import { getDeployment, listDeployments } from '../deployments/deployments.repository.js';
import { listSessions } from '../processes/sessions.repository.js';
import { getProjectSamples } from '../monitoring/metrics.repository.js';
import { requireAuth } from '../auth/auth.service.js';

const envSchema = z.record(z.string().max(128), z.string().max(16_384));

const executionSchema = z
  .object({
    id: z.string().min(1).max(64).optional(),
    label: z.string().max(120).optional(),
    command: z.string().min(1).max(4096),
    workingDirectory: z.string().max(4096).optional(),
    runner: z.boolean().optional(),
  })
  .strict();

const executionsSchema = z.array(executionSchema).max(50);

const runnerSchema = z
  .object({
    id: z.string().min(1).max(64).optional(),
    label: z.string().max(120).optional(),
    command: z.string().min(1).max(4096),
    workingDirectory: z.string().max(4096).optional(),
    port: z.number().int().min(1).max(65535).nullable().optional(),
  })
  .strict();

const runnersSchema = z.array(runnerSchema).min(1).max(50);

const runnerIdsBodySchema = z
  .object({
    runnerIds: z.array(z.string().min(1).max(64)).max(50).optional(),
  })
  .strict()
  .default({});

const manualExecutionSchema = z
  .object({
    id: z.string().min(1).max(64).optional(),
    label: z.string().max(120).optional(),
    command: z.string().min(1).max(4096),
    workingDirectory: z.string().max(4096).optional(),
  })
  .strict();

const manualExecutionsSchema = z.array(manualExecutionSchema).max(50);

const dependencySchema = z
  .object({
    id: z.string().min(1).max(64).optional(),
    kind: z.enum(['project', 'systemd']),
    target: z.string().max(512),
    label: z.string().max(120).optional(),
  })
  .strict();

const dependenciesSchema = z.array(dependencySchema).max(50);

const createSchema = z
  .object({
    name: z.string().min(2).max(80),
    sourceType: z.enum(['git', 'local']).optional(),
    repositoryUrl: z.string().min(1).max(2048).optional(),
    branch: z.string().min(1).max(255).optional(),
    installDirectory: z.string().max(4096).optional(),
    executions: executionsSchema.default([]),
    runners: runnersSchema,
    manualExecutions: manualExecutionsSchema.optional(),
    dependencies: dependenciesSchema.optional(),
    environmentVariables: envSchema.optional(),
    port: z.number().int().min(1).max(65535).nullable().optional(),
    restartPolicy: z.enum(['always', 'on-failure', 'never']).optional(),
    maxRestarts: z.number().int().min(0).max(100).optional(),
    restartDelayMs: z.number().int().min(0).max(300_000).optional(),
    stopTimeoutMs: z.number().int().min(500).max(120_000).optional(),
  })
  .strict();

// Do not derive this with .partial(): Zod keeps the branch default and would
// silently reset a project's branch on an unrelated PATCH.
const updateSchema = z
  .object({
    name: z.string().min(2).max(80).optional(),
    repositoryUrl: z.string().min(1).max(2048).optional(),
    branch: z.string().min(1).max(255).optional(),
    installDirectory: z.string().min(1).max(4096).optional(),
    executions: executionsSchema.optional(),
    runners: runnersSchema.optional(),
    manualExecutions: manualExecutionsSchema.optional(),
    dependencies: dependenciesSchema.optional(),
    environmentVariables: envSchema.optional(),
    port: z.number().int().min(1).max(65535).nullable().optional(),
    restartPolicy: z.enum(['always', 'on-failure', 'never']).optional(),
    maxRestarts: z.number().int().min(0).max(100).optional(),
    restartDelayMs: z.number().int().min(0).max(300_000).optional(),
    stopTimeoutMs: z.number().int().min(500).max(120_000).optional(),
  })
  .strict();

const deploySchema = z
  .object({
    commitHash: z.string().regex(/^[0-9a-f]{7,40}$/i).optional(),
    force: z.boolean().optional(),
    preserveEnv: z.boolean().optional(),
    runnerIds: z.array(z.string().min(1).max(64)).max(50).optional(),
  })
  .strict()
  .default({});

const deleteSchema = z
  .object({
    deleteDirectory: z.boolean().default(false),
    confirmName: z.string().max(80).optional(),
  })
  .strict()
  .default({ deleteDirectory: false });

const logsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(2000).default(500),
  before: z.string().max(256).optional(),
  types: z.string().optional(),
  runnerId: z.string().max(64).optional(),
  search: z.string().max(200).optional(),
});

const reorderSchema = z
  .object({
    ids: z.array(z.string().uuid()).max(10_000),
  })
  .strict();

const hoursQuerySchema = z.object({
  hours: z.coerce.number().min(1).max(24 * 90).default(6),
});

const directoryQuerySchema = z.object({
  input: z.string().max(4096).default(''),
  scope: z.enum(['git', 'local']).default('git'),
});

const subdirectoryQuerySchema = z.object({
  base: z.string().min(1).max(4096),
  input: z.string().max(4096).default(''),
  scope: z.enum(['git', 'local']).default('git'),
});

const envUnlockSchema = z
  .object({
    password: z.string().min(1).max(512),
  })
  .strict();

const envWriteSchema = z
  .object({
    content: z.string().max(256 * 1024),
  })
  .strict();

const filesOtpVerifySchema = z
  .object({
    code: z.string().trim().regex(/^\d{6}$/, 'Enter a 6-digit numeric code'),
  })
  .strict();

const filesListQuerySchema = z.object({
  path: z.string().max(4096).default(''),
});

const filesContentQuerySchema = z.object({
  path: z.string().min(1).max(4096),
});

const filesWriteSchema = z
  .object({
    path: z.string().min(1).max(4096),
    content: z.string().max(MAX_PROJECT_FILE_BYTES),
  })
  .strict();

const filesBackupSchema = z
  .object({
    path: z.string().min(1).max(4096),
    enabled: z.boolean(),
  })
  .strict();

export async function registerProjectRoutes(app: FastifyInstance): Promise<void> {
  const guard = { preHandler: requireAuth };
  const downloadGuard = {
    preHandler: requireAuth,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  };
  const service = app.projectsService;
  const filesTwoFactor = new ProjectFilesTwoFactorService();
  app.authService.onSessionRevoked((sessionId) => {
    filesTwoFactor.revokeSession(sessionId);
  });

  app.get('/api/projects', guard, async () => service.list());

  app.put('/api/projects/order', guard, async (request) => {
    const input = parseInput(reorderSchema, request.body, 'Project order');
    return service.reorder(input.ids);
  });

  app.get('/api/projects/dependencies/systemd-units', guard, async () => {
    return { units: await listSystemdUnits() };
  });

  app.post('/api/projects', guard, async (request, reply) => {
    const input = parseInput(createSchema, request.body, 'Project');
    const project = await service.create(input);
    app.realtimeHub.broadcastProject(project);
    reply.code(201);
    return project;
  });

  app.get('/api/projects/directories', {
    preHandler: requireAuth,
    config: { rateLimit: { max: 300, timeWindow: '1 minute' } },
  }, async (request) => {
    const query = parseInput(directoryQuerySchema, request.query, 'Directory query');
    return { directories: await listDirectories(query.input, query.scope) };
  });

  app.get('/api/projects/subdirectories', {
    preHandler: requireAuth,
    config: { rateLimit: { max: 300, timeWindow: '1 minute' } },
  }, async (request) => {
    const query = parseInput(subdirectoryQuerySchema, request.query, 'Subdirectory query');
    return {
      directories: await listSubdirectories(query.base, query.input, query.scope),
    };
  });

  app.get('/api/projects/:id', guard, async (request) => {
    const { id } = request.params as { id: string };
    return service.get(id);
  });

  app.get('/api/projects/:id/readme', guard, async (request) => {
    const { id } = request.params as { id: string };
    return service.readReadme(id);
  });

  app.post(
    '/api/projects/:id/env/unlock',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      assertSecureEnvTransport(request);
      await service.get(id);
      const input = parseInput(envUnlockSchema, request.body, 'Unlock request');
      const valid = await app.authService.verifyPassword(input.password, request.ip);
      if (!valid) {
        request.log.warn({ projectId: id, ip: request.ip }, 'failed project env unlock');
        throw new UnauthorizedError('Invalid password');
      }
      const user = request.user;
      if (!user) throw new UnauthorizedError();
      reply.header('Cache-Control', 'no-store');
      return app.authService.issueEnvToken(id, user.sessionId);
    },
  );

  app.post('/api/projects/:id/env/lock', guard, async (request, reply) => {
    const { id } = request.params as { id: string };
    await service.get(id);
    const token = envToken(request);
    if (token) app.authService.revokeEnvToken(token);
    reply.header('Cache-Control', 'no-store');
    return { ok: true };
  });

  app.get('/api/projects/:id/env', guard, async (request, reply) => {
    const { id } = request.params as { id: string };
    assertSecureEnvTransport(request);
    const project = await service.getRow(id);
    requireEnvAccess(app, request, id);
    reply.header('Cache-Control', 'no-store');
    return readProjectEnv(project.installDirectory);
  });

  app.put(
    '/api/projects/:id/env',
    { preHandler: requireAuth, bodyLimit: 512 * 1024 },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      assertSecureEnvTransport(request);
      const project = await service.getRow(id);
      requireEnvAccess(app, request, id);
      const input = parseInput(envWriteSchema, request.body, 'Environment file');
      reply.header('Cache-Control', 'no-store');
      return writeProjectEnv(project.installDirectory, input.content);
    },
  );

  app.get('/api/projects/:id/files/unlock/status', guard, async (request, reply) => {
    const { id } = request.params as { id: string };
    await service.get(id);
    reply.header('Cache-Control', 'no-store');
    return filesTwoFactor.getStatus(
      request.user?.sessionId ?? '',
      id,
      config.firewallTwoFactorEmail,
      filesToken(request),
    );
  });

  app.post(
    '/api/projects/:id/files/unlock/send',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      assertSecureFilesTransport(request);
      const project = await service.get(id);
      const input = parseInput(envUnlockSchema, request.body, 'Unlock request');
      const valid = await app.authService.verifyPassword(input.password, request.ip);
      if (!valid) {
        request.log.warn({ projectId: id, ip: request.ip }, 'failed project files unlock password');
        throw new UnauthorizedError('Invalid password');
      }
      const user = request.user;
      if (!user) throw new UnauthorizedError();
      reply.header('Cache-Control', 'no-store');
      return filesTwoFactor.sendCode(
        user.sessionId,
        id,
        project.name,
        config.firewallTwoFactorEmail,
      );
    },
  );

  app.post(
    '/api/projects/:id/files/unlock/verify',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      assertSecureFilesTransport(request);
      await service.get(id);
      const { code } = parseInput(filesOtpVerifySchema, request.body, 'Verification code');
      const user = request.user;
      if (!user) throw new UnauthorizedError();
      reply.header('Cache-Control', 'no-store');
      return filesTwoFactor.verifyCode(user.sessionId, id, code);
    },
  );

  app.post('/api/projects/:id/files/lock', guard, async (request, reply) => {
    const { id } = request.params as { id: string };
    await service.get(id);
    filesTwoFactor.revokeToken(request.user?.sessionId ?? '', id, filesToken(request));
    reply.header('Cache-Control', 'no-store');
    return { ok: true };
  });

  app.get('/api/projects/:id/files/list', guard, async (request, reply) => {
    const { id } = request.params as { id: string };
    assertSecureFilesTransport(request);
    const project = await service.getRow(id);
    requireFilesAccess(filesTwoFactor, request, id);
    const query = parseInput(filesListQuerySchema, request.query, 'Directory path');
    reply.header('Cache-Control', 'no-store');
    return listProjectFiles(
      project.installDirectory,
      query.path,
      parseBackupFiles(project.backupFiles),
    );
  });

  app.put('/api/projects/:id/files/backup', guard, async (request, reply) => {
    const { id } = request.params as { id: string };
    assertSecureFilesTransport(request);
    await service.getRow(id);
    requireFilesAccess(filesTwoFactor, request, id);
    const input = parseInput(filesBackupSchema, request.body, 'Backup file setting');
    const updated = await service.setBackupFile(id, input.path, input.enabled);
    app.realtimeHub.broadcastProject(updated);
    reply.header('Cache-Control', 'no-store');
    return { path: input.path, enabled: input.enabled, backupFiles: updated.backupFiles };
  });

  app.get('/api/projects/:id/files/content', guard, async (request, reply) => {
    const { id } = request.params as { id: string };
    assertSecureFilesTransport(request);
    const project = await service.getRow(id);
    requireFilesAccess(filesTwoFactor, request, id);
    const query = parseInput(filesContentQuerySchema, request.query, 'File path');
    reply.header('Cache-Control', 'no-store');
    return readProjectFile(project.installDirectory, query.path);
  });

  app.put(
    '/api/projects/:id/files/content',
    { preHandler: requireAuth, bodyLimit: 1024 * 1024 },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      assertSecureFilesTransport(request);
      const project = await service.getRow(id);
      requireFilesAccess(filesTwoFactor, request, id);
      const input = parseInput(filesWriteSchema, request.body, 'Project file');
      reply.header('Cache-Control', 'no-store');
      return writeProjectFile(project.installDirectory, input.path, input.content);
    },
  );

  app.patch('/api/projects/:id', guard, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(updateSchema, request.body, 'Project update') as ProjectUpdateInput;
    const project = await service.update(id, input);
    app.realtimeHub.broadcastProject(project);
    return project;
  });

  app.delete('/api/projects/:id', guard, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(deleteSchema, request.body ?? {}, 'Delete request');
    await service.deleteProject(id, input);
    app.realtimeHub.broadcastProjectRemoved(id);
    return { ok: true };
  });

  app.post('/api/projects/:id/start', guard, async (request) => {
    const { id } = request.params as { id: string };
    const { runnerIds } = parseInput(runnerIdsBodySchema, request.body ?? {}, 'Start request');
    const outcome = await service.start(id, runnerIds);
    app.realtimeHub.broadcastProject(outcome.project);
    return outcome;
  });

  app.post('/api/projects/:id/stop', guard, async (request) => {
    const { id } = request.params as { id: string };
    const { runnerIds } = parseInput(runnerIdsBodySchema, request.body ?? {}, 'Stop request');
    const project = await service.stop(id, runnerIds);
    app.realtimeHub.broadcastProject(project);
    return project;
  });

  app.post('/api/projects/:id/restart', guard, async (request) => {
    const { id } = request.params as { id: string };
    const { runnerIds } = parseInput(runnerIdsBodySchema, request.body ?? {}, 'Restart request');
    const outcome = await service.restart(id, runnerIds);
    app.realtimeHub.broadcastProject(outcome.project);
    return outcome;
  });

  app.delete('/api/projects/:id/process', guard, async (request) => {
    const { id } = request.params as { id: string };
    const { runnerIds } = parseInput(runnerIdsBodySchema, request.body ?? {}, 'Delete process request');
    const project = await service.deleteProcess(id, runnerIds);
    app.realtimeHub.broadcastProject(project);
    return project;
  });

  app.post('/api/projects/:id/deploy', guard, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(deploySchema, request.body ?? {}, 'Deploy request');
    const deployment = await app.deploymentManager.deploy(id, input);
    const row = await service.getRow(id);
    await app.resourceMonitor.refreshProjectDiskUsage(id, row.installDirectory);
    const project = await service.get(id);
    app.realtimeHub.broadcastProject(project);
    return deployment;
  });

  app.post(
    '/api/projects/:id/manual-executions/:executionId/run',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { id, executionId } = request.params as { id: string; executionId: string };
      return service.runManualExecution(id, executionId);
    },
  );

  app.get('/api/projects/:id/deployments', guard, async (request) => {
    const { id } = request.params as { id: string };
    await service.get(id);
    const rows = await listDeployments(id, 50);
    return rows.map((row) => toDeploymentDto(row));
  });

  app.get('/api/projects/:id/deployments/:deploymentId', guard, async (request) => {
    const { id, deploymentId } = request.params as { id: string; deploymentId: string };
    await service.get(id);
    const row = await getDeployment(deploymentId);
    if (!row || row.projectId !== id) throw new NotFoundError('Deployment not found');
    const dto = toDeploymentDto(row, undefined, true);
    const liveLogs = taskRegistry.getLiveDeploymentLogs(deploymentId);
    if (liveLogs !== null) dto.logs = liveLogs;
    return dto;
  });

  app.get('/api/projects/:id/logs', guard, async (request) => {
    const { id } = request.params as { id: string };
    await service.get(id);
    const query = parseInput(logsQuerySchema, request.query, 'Log query');
    await app.logManager.flushPending();
    return queryProjectLogs(id, {
      limit: query.limit,
      before: query.before,
      types: parseLogTypes(query.types),
      runnerId: query.runnerId,
      search: query.search,
    });
  });

  app.get('/api/projects/:id/logs/download', downloadGuard, async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = await service.get(id);
    const query = parseLogTypes((request.query as { types?: string }).types);
    await app.logManager.flushPending();
    const rows = await exportProjectLogs(id, query);
    const body = rows
      .map(
        (row) =>
          `[${row.timestamp}] [${row.type}]${row.runnerLabel ? ` [${row.runnerLabel}]` : ''} ${row.message}`,
      )
      .join('\n');
    reply
      .header('Content-Type', 'text/plain; charset=utf-8')
      .header(
        'Content-Disposition',
        `attachment; filename="${project.slug}-logs.txt"`,
      );
    return body || 'No logs have been recorded yet.\n';
  });

  app.get('/api/projects/:id/metrics', guard, async (request) => {
    const { id } = request.params as { id: string };
    const project = await service.get(id);
    const query = parseInput(hoursQuerySchema, request.query, 'Metrics query');
    const since = new Date(Date.now() - query.hours * 60 * 60 * 1000);
    const samples = await getProjectSamples(id, since);
    return { current: project.runtime, samples };
  });

  app.get('/api/projects/:id/sessions', guard, async (request) => {
    const { id } = request.params as { id: string };
    await service.get(id);
    const rows = await listSessions(id, 30);
    return rows.map((row) => ({
      id: row.id,
      projectId: row.projectId,
      runnerId: row.runnerId ?? null,
      pid: row.pid,
      sessionUuid: row.sessionUuid,
      command: row.command,
      status: row.status,
      startedAt: row.startedAt.toISOString(),
      stoppedAt: row.stoppedAt ? row.stoppedAt.toISOString() : null,
      exitCode: row.exitCode,
      exitSignal: row.exitSignal,
      processStartTime: row.processStartTime,
    }));
  });

  app.get('/api/projects/:id/git/status', guard, async (request) => {
    const { id } = request.params as { id: string };
    const project = await service.get(id);
    return app.gitManager.status(project.installDirectory, project.branch);
  });

  app.get('/api/projects/:id/git/branches', guard, async (request) => {
    const { id } = request.params as { id: string };
    const project = await service.get(id);
    return app.gitManager.listBranches(project.installDirectory);
  });
}

function envToken(request: FastifyRequest): string {
  const value = request.headers['x-project-env-token'];
  return typeof value === 'string' ? value : '';
}

/**
 * The password and .env contents must never travel over plaintext HTTP on a
 * network. Loopback is allowed; anything behind a proxy must correctly report
 * HTTPS via trustProxy / X-Forwarded-Proto.
 */
function assertSecureEnvTransport(request: FastifyRequest): void {
  const forwarded =
    request.headers['x-forwarded-for'] !== undefined ||
    request.headers['x-forwarded-proto'] !== undefined;
  if (isSecureTransport(request.protocol, request.ip, forwarded)) return;
  throw new AppError(
    'HTTPS is required to unlock or edit .env. Use a TLS reverse proxy and set SERVER_MANAGER_TRUST_PROXY=true.',
    { statusCode: 426, code: 'https_required' },
  );
}

function requireEnvAccess(
  app: FastifyInstance,
  request: FastifyRequest,
  projectId: string,
): void {
  const token = envToken(request);
  if (
    !token ||
    !app.authService.verifyEnvToken(projectId, request.user?.sessionId ?? '', token)
  ) {
    throw new UnauthorizedError('Unlock the .env editor again');
  }
}

function filesToken(request: FastifyRequest): string | undefined {
  const value = request.headers['x-project-files-token'];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function assertSecureFilesTransport(request: FastifyRequest): void {
  const forwarded =
    request.headers['x-forwarded-for'] !== undefined ||
    request.headers['x-forwarded-proto'] !== undefined;
  if (isSecureTransport(request.protocol, request.ip, forwarded)) return;
  throw new AppError(
    'HTTPS is required to unlock or edit project files. Use a TLS reverse proxy and set SERVER_MANAGER_TRUST_PROXY=true.',
    { statusCode: 426, code: 'https_required' },
  );
}

function requireFilesAccess(
  filesTwoFactor: ProjectFilesTwoFactorService,
  request: FastifyRequest,
  projectId: string,
): void {
  const token = filesToken(request);
  if (!filesTwoFactor.verifyToken(request.user?.sessionId ?? '', projectId, token)) {
    throw new UnauthorizedError('Verify your password and OTP code to unlock Files again');
  }
}
