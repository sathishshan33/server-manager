import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseInput } from '../../lib/http.js';
import { requireAuth } from '../auth/auth.service.js';
import { GroupsService } from './groups.service.js';

const groupCreateSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(500).nullable().optional(),
    projectIds: z.array(z.string().uuid()).max(500).default([]),
  })
  .strict();

const groupUpdateSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    projectIds: z.array(z.string().uuid()).max(500).optional(),
  })
  .strict();

const reorderSchema = z
  .object({
    projectIds: z.array(z.string().uuid()).max(500),
  })
  .strict();

const reorderGroupsSchema = z
  .object({
    ids: z.array(z.string().uuid()).max(10_000),
  })
  .strict();

const idParamSchema = z.object({
  id: z.string().uuid(),
});

const groupActionSchema = z
  .object({
    runnerSelections: z
      .record(z.string().uuid(), z.array(z.string().min(1).max(64)).max(50))
      .optional(),
  })
  .strict()
  .default({});

export async function registerGroupRoutes(app: FastifyInstance): Promise<void> {
  const service = new GroupsService(app.projectsService);

  app.get('/api/groups', { preHandler: requireAuth }, async () => service.list());

  app.put('/api/groups/order', { preHandler: requireAuth }, async (request) => {
    const input = parseInput(reorderGroupsSchema, request.body, 'Group order');
    return service.reorderGroups(input.ids);
  });

  app.post(
    '/api/groups',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const input = parseInput(groupCreateSchema, request.body, 'Project group');
      const group = await service.create(input);
      return reply.code(201).send(group);
    },
  );

  app.patch(
    '/api/groups/:id',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { id } = parseInput(idParamSchema, request.params, 'Group ID');
      const input = parseInput(groupUpdateSchema, request.body, 'Project group');
      return service.update(id, input);
    },
  );

  app.delete(
    '/api/groups/:id',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { id } = parseInput(idParamSchema, request.params, 'Group ID');
      await service.delete(id);
      return { ok: true };
    },
  );

  app.post(
    '/api/groups/:id/reorder',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { id } = parseInput(idParamSchema, request.params, 'Group ID');
      const { projectIds } = parseInput(reorderSchema, request.body, 'Group order');
      return service.reorder(id, projectIds);
    },
  );

  for (const action of ['start', 'stop', 'restart'] as const) {
    app.post(
      `/api/groups/:id/${action}`,
      {
        preHandler: requireAuth,
        config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      },
      async (request) => {
        const { id } = parseInput(idParamSchema, request.params, 'Group ID');
        const { runnerSelections } = parseInput(groupActionSchema, request.body ?? {}, 'Group action');
        return service.runLifecycleAction(
          id,
          action,
          (project) => {
            app.realtimeHub.broadcastProject(project);
          },
          runnerSelections,
        );
      },
    );
  }
}
