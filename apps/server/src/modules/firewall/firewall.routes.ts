import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  UFW_DIRECTIONS,
  UFW_LOGGING_LEVELS,
  UFW_POLICIES,
  UFW_PROTOCOLS,
  UFW_RULE_ACTIONS,
} from '@server-manager/shared';
import { UnauthorizedError } from '../../lib/errors.js';
import { parseInput } from '../../lib/http.js';
import { requireAuth } from '../auth/auth.service.js';
import { FirewallTwoFactorService } from './firewall-2fa.service.js';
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

const verifyCodeSchema = z
  .object({
    code: z.string().trim().regex(/^\d{6}$/, 'Enter a 6-digit numeric code'),
  })
  .strict();

function readFirewallToken(request: FastifyRequest): string | undefined {
  const header = request.headers['x-firewall-token'];
  return typeof header === 'string' && header.trim() ? header.trim() : undefined;
}

export async function registerFirewallRoutes(app: FastifyInstance): Promise<void> {
  const twoFactor = new FirewallTwoFactorService();

  const requireFirewall2FA = async (request: FastifyRequest): Promise<void> => {
    await requireAuth(request);
    const sessionId = request.user?.sessionId ?? '';
    const token = readFirewallToken(request);
    if (!twoFactor.verifyToken(sessionId, token)) {
      throw new UnauthorizedError('Email 2FA verification required for Firewall access');
    }
  };

  app.get(
    '/api/firewall/2fa/status',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    },
    async (request) => {
      const settings = app.settingsService.get();
      return twoFactor.getStatus(
        request.user?.sessionId ?? '',
        settings.firewallTwoFactorEmail,
        readFirewallToken(request),
      );
    },
  );

  app.post(
    '/api/firewall/2fa/send',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    },
    async (request) => {
      const settings = app.settingsService.get();
      return twoFactor.sendCode(
        request.user?.sessionId ?? '',
        settings.firewallTwoFactorEmail,
      );
    },
  );

  app.post(
    '/api/firewall/2fa/verify',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { code } = parseInput(verifyCodeSchema, request.body, 'Verification code');
      return twoFactor.verifyCode(request.user?.sessionId ?? '', code);
    },
  );

  app.post(
    '/api/firewall/2fa/lock',
    {
      preHandler: requireAuth,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      twoFactor.revokeToken(request.user?.sessionId ?? '', readFirewallToken(request));
      return { ok: true };
    },
  );

  app.get(
    '/api/firewall/status',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    },
    async () => getFirewallStatus(),
  );

  app.post(
    '/api/firewall/enable',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async () => runFirewallAction({ action: 'enable' }),
  );

  app.post(
    '/api/firewall/reload',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async () => runFirewallAction({ action: 'reload' }),
  );

  app.patch(
    '/api/firewall/defaults',
    {
      preHandler: requireFirewall2FA,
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
      preHandler: requireFirewall2FA,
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
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { number } = parseInput(ruleNumberParamsSchema, request.params, 'Rule number');
      return runFirewallAction({ action: 'delete_rule', payload: { number } });
    },
  );
}
