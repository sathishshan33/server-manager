import type { FastifyInstance } from 'fastify';
import { NotFoundError } from '../../lib/errors.js';
import { toDeploymentDto } from '../../lib/format.js';
import { taskRegistry } from '../../lib/task-registry.js';
import { requireAuth } from '../auth/auth.service.js';
import { getDeployment, listRecentDeployments } from './deployments.repository.js';

export async function registerDeploymentRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/deployments', { preHandler: requireAuth }, async () => {
    const rows = await listRecentDeployments(100);
    return rows.map((row) => toDeploymentDto(row, row.projectName));
  });

  app.get('/api/deployments/:id', { preHandler: requireAuth }, async (request) => {
    const { id } = request.params as { id: string };
    const row = await getDeployment(id);
    if (!row) throw new NotFoundError('Deployment not found');
    const dto = toDeploymentDto(row, undefined, true);
    const liveLogs = taskRegistry.getLiveDeploymentLogs(id);
    if (liveLogs !== null) dto.logs = liveLogs;
    return dto;
  });
}
