import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parseInput } from '../../lib/http.js';
import { requireAuth } from '../auth/auth.service.js';
import { CloudflareTunnelService } from './cloudflare.service.js';

const HOSTNAME_REGEX = /^(?:\*\.)?[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const ingressInputSchema = z
  .object({
    hostname: z
      .string()
      .trim()
      .min(1)
      .max(253)
      .refine((v) => HOSTNAME_REGEX.test(v), 'Enter a valid hostname (e.g. app.example.com)'),
    path: z
      .string()
      .trim()
      .max(256)
      .optional()
      .refine((v) => !v || !/\s/.test(v), 'Path cannot contain whitespace'),
    service: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine(
        (v) => /^(https?|tcp|ssh|rdp|unix|http_status):/i.test(v),
        'Service must start with http://, https://, tcp://, ssh://, unix:, or http_status:',
      ),
    noTlsVerify: z.boolean().optional(),
    httpHostHeader: z.string().trim().max(253).optional(),
    syncDns: z.boolean().optional(),
  })
  .strict();

const indexParamsSchema = z.object({
  index: z.coerce.number().int().min(0).max(500),
});

const deleteQuerySchema = z.object({
  deleteDns: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

export async function registerTunnelRoutes(app: FastifyInstance): Promise<void> {
  const service = new CloudflareTunnelService();

  app.get(
    '/api/tunnels/status',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    },
    async () => service.getStatus(),
  );

  app.post(
    '/api/tunnels/rules',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(ingressInputSchema, request.body, 'Tunnel endpoint');
      return service.addRule(payload);
    },
  );

  app.patch(
    '/api/tunnels/rules/:index',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { index } = parseInput(indexParamsSchema, request.params, 'Rule index');
      const payload = parseInput(ingressInputSchema, request.body, 'Tunnel endpoint');
      return service.updateRule(index, payload);
    },
  );

  app.delete(
    '/api/tunnels/rules/:index',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { index } = parseInput(indexParamsSchema, request.params, 'Rule index');
      const { deleteDns } = parseInput(deleteQuerySchema, request.query, 'Query');
      return service.deleteRule(index, deleteDns);
    },
  );
}
