import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseInput, parseLogTypes } from '../../lib/http.js';
import { requireAuth } from '../auth/auth.service.js';
import { listProjectRows } from '../projects/projects.repository.js';
import { queryRecentLogs } from './log-files.js';

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(1000).default(300),
  before: z.string().max(256).optional(),
  projectId: z.string().uuid().optional(),
  runnerId: z.string().max(64).optional(),
  types: z.string().optional(),
  search: z.string().max(200).optional(),
});

export async function registerLogRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/logs', { preHandler: requireAuth }, async (request) => {
    const query = parseInput(querySchema, request.query, 'Log query');
    await app.logManager.flushPending();
    const [result, projects] = await Promise.all([
      queryRecentLogs({
        limit: query.limit,
        projectId: query.projectId,
        runnerId: query.runnerId,
        before: query.before,
        types: parseLogTypes(query.types),
        search: query.search,
      }),
      listProjectRows(),
    ]);
    const names = new Map(projects.map((p) => [p.id, p.name]));
    return {
      nextCursor: result.nextCursor,
      logs: result.logs.map((entry) => ({
        ...entry,
        projectName: names.get(entry.projectId) ?? null,
      })),
    };
  });
}
