import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  UFW_DIRECTIONS,
  UFW_LOGGING_LEVELS,
  UFW_POLICIES,
  UFW_PROTOCOLS,
  UFW_RULE_ACTIONS,
} from '@server-manager/shared';
import { parseInput } from '../../lib/http.js';
import { requireAuth } from '../auth/auth.service.js';
import { getFirewallStatus, runFirewallAction } from './ufw-client.js';

const ruleSchema = z
  .object({
    action: z.enum(UFW_RULE_ACTIONS),
    direction: z.enum(UFW_DIRECTIONS).default('in'),
    protocol: z.enum(UFW_PROTOCOLS).default('any'),
    port: z.string().trim().max(16).optional(),
    from: z.string().trim().max(64).optional(),
    to: z.string().trim().max(64).optional(),
    interfaceName: z.string().trim().max(32).optional(),
    appProfile: z.string().trim().max(64).optional(),
    comment: z.string().trim().max(128).optional(),
    insertAt: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();

const defaultsSchema = z
  .object({
    incoming: z.enum(UFW_POLICIES).optional(),
    outgoing: z.enum(UFW_POLICIES).optional(),
    routed: z.enum(UFW_POLICIES).optional(),
    logging: z.enum(UFW_LOGGING_LEVELS).optional(),
  })
  .strict();

const ruleNumberParamsSchema = z.object({
  number: z.coerce.number().int().min(1).max(10_000),
});

export async function registerFirewallRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/api/firewall/status',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    },
    async () => getFirewallStatus(),
  );

  app.post(
    '/api/firewall/enable',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async () => runFirewallAction({ action: 'enable' }),
  );

  app.post(
    '/api/firewall/disable',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async () => runFirewallAction({ action: 'disable' }),
  );

  app.post(
    '/api/firewall/reload',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async () => runFirewallAction({ action: 'reload' }),
  );

  app.post(
    '/api/firewall/reset',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async () => runFirewallAction({ action: 'reset' }),
  );

  app.patch(
    '/api/firewall/defaults',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(defaultsSchema, request.body, 'Firewall defaults');
      return runFirewallAction({ action: 'set_defaults', payload });
    },
  );

  app.post(
    '/api/firewall/rules',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(ruleSchema, request.body, 'Firewall rule');
      return runFirewallAction({ action: 'add_rule', payload });
    },
  );

  app.delete(
    '/api/firewall/rules/:number',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { number } = parseInput(ruleNumberParamsSchema, request.params, 'Rule number');
      return runFirewallAction({ action: 'delete_rule', payload: { number } });
    },
  );
}
