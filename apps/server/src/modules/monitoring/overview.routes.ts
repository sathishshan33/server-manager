import type { FastifyInstance } from 'fastify';
import { config } from '../../config.js';
import { requireAuth } from '../auth/auth.service.js';

export async function registerOverviewRoutes(
  app: FastifyInstance,
  overviewService: import('./overview.service.js').OverviewService,
): Promise<void> {
  app.get(
    '/api/health',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async () => {
      return {
        status: 'ok',
        name: 'Server-manager',
        version: config.version,
        uptimeSeconds: Math.floor(process.uptime()),
      };
    },
  );

  app.get('/api/overview', { preHandler: requireAuth }, async () => {
    return overviewService.build();
  });

  app.get('/api/daemon', { preHandler: requireAuth }, async () => {
    return overviewService.daemonInfo();
  });
}
