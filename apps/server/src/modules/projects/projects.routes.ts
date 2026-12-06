import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LogType, ProjectUpdateInput } from '@server-manager/shared';
import { parseInput, parseLogTypes } from '../../lib/http.js';
import { NotFoundError } from '../../lib/errors.js';
import { toDeploymentDto } from '../../lib/format.js';
import { exportLogs, queryLogs } from '../logs/logs.repository.js';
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
    runner: z.boolean().optional(),
  })
  .strict();

const executionsSchema = z.array(executionSchema).min(1).max(50);

const createSchema = z
  .object({
    name: z.string().min(2).max(80),
    sourceType: z.enum(['git', 'local']).optional(),
    repositoryUrl: z.string().min(1).max(2048).optional(),
    branch: z.string().min(1).max(255).optional(),
    installDirectory: z.string().min(1).max(4096),
    executions: executionsSchema,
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
  beforeId: z.coerce.number().int().positive().optional(),
  types: z.string().optional(),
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

export async function registerProjectRoutes(app: FastifyInstance): Promise<void> {
  const guard = { preHandler: requireAuth };
  const downloadGuard = {
    preHandler: requireAuth,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  };
  const service = app.projectsService;

  app.get('/api/projects', guard, async () => service.list());

  app.put('/api/projects/order', guard, async (request) => {
    const input = parseInput(reorderSchema, request.body, 'Project order');
    return service.reorder(input.ids);
  });

  app.post('/api/projects', guard, async (request, reply) => {
    const input = parseInput(createSchema, request.body, 'Project');
    const project = await service.create(input);
    app.realtimeHub.broadcastProject(project);
    reply.code(201);
    return project;
  });

  app.get('/api/projects/:id', guard, async (request) => {
    const { id } = request.params as { id: string };
    return service.get(id);
  });

  app.get('/api/projects/:id/readme', guard, async (request) => {
    const { id } = request.params as { id: string };
    return service.readReadme(id);
  });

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
    const project = await service.start(id);
    app.realtimeHub.broadcastProject(project);
    return project;
  });

  app.post('/api/projects/:id/stop', guard, async (request) => {
    const { id } = request.params as { id: string };
    const project = await service.stop(id);
    app.realtimeHub.broadcastProject(project);
    return project;
  });

  app.post('/api/projects/:id/restart', guard, async (request) => {
    const { id } = request.params as { id: string };
    const project = await service.restart(id);
    app.realtimeHub.broadcastProject(project);
    return project;
  });

  app.delete('/api/projects/:id/process', guard, async (request) => {
    const { id } = request.params as { id: string };
    const project = await service.deleteProcess(id);
    app.realtimeHub.broadcastProject(project);
    return project;
  });

  app.post('/api/projects/:id/deploy', guard, async (request) => {
    const { id } = request.params as { id: string };
    const input = parseInput(deploySchema, request.body ?? {}, 'Deploy request');
    const deployment = await app.deploymentManager.deploy(id, input);
    const project = await service.get(id);
    app.realtimeHub.broadcastProject(project);
    return deployment;
  });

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
    return toDeploymentDto(row, undefined, true);
  });

  app.get('/api/projects/:id/logs', guard, async (request) => {
    const { id } = request.params as { id: string };
    await service.get(id);
    const query = parseInput(logsQuerySchema, request.query, 'Log query');
    const result = await queryLogs({
      projectId: id,
      limit: query.limit,
      beforeId: query.beforeId,
      types: parseLogTypes(query.types),
      search: query.search,
    });
    return {
      logs: result.rows.map((row) => ({
        id: row.id,
        projectId: row.projectId,
        sessionId: row.sessionId,
        type: row.logType as LogType,
        message: row.message,
        timestamp: row.timestamp.toISOString(),
      })),
      nextCursor: result.nextCursor,
    };
  });

  app.get('/api/projects/:id/logs/download', downloadGuard, async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = await service.get(id);
    const query = parseLogTypes((request.query as { types?: string }).types);
    const rows = await exportLogs({ projectId: id, types: query });
    const body = rows
      .reverse()
      .map(
        (row) =>
          `[${row.timestamp.toISOString()}] [${row.logType}] ${row.message}`,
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
