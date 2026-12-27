import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  IPTABLES_ACTIONS,
  IPTABLES_PROTOCOLS,
  IPTABLES_TABLES,
  UFW_DIRECTIONS,
  UFW_LOGGING_LEVELS,
  UFW_POLICIES,
  UFW_PROTOCOLS,
  UFW_RULE_ACTIONS,
  type FirewallDiscoveryResponse,
} from '@server-manager/shared';
import { config } from '../../config.js';
import { UnauthorizedError } from '../../lib/errors.js';
import { parseInput } from '../../lib/http.js';
import { requireAuth } from '../auth/auth.service.js';
import { FirewallTwoFactorService } from './firewall-2fa.service.js';
import {
  getFirewallSnapshotById,
  listFirewallAuditLogs,
  markFirewallAuditRestored,
  recordFirewallAudit,
} from './firewall-audit.repository.js';
import { discoverFirewall, getFirewallStatus, runFirewallMutation } from './ufw-client.js';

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

const iptablesRuleSchema = z
  .object({
    family: z.enum(['ipv4', 'ipv6']).default('ipv4'),
    table: z.enum(IPTABLES_TABLES).default('filter'),
    chain: z.string().trim().min(1).max(64),
    position: z.number().int().min(1).max(10_000).optional(),
    action: z.enum(IPTABLES_ACTIONS),
    protocol: z.enum(IPTABLES_PROTOCOLS).default('all'),
    source: z.string().trim().max(64).optional(),
    destination: z.string().trim().max(64).optional(),
    sourcePort: z.string().trim().max(16).optional(),
    destinationPort: z.string().trim().max(16).optional(),
    inInterface: z.string().trim().max(32).optional(),
    outInterface: z.string().trim().max(32).optional(),
    ctstate: z.string().trim().max(64).optional(),
    comment: z.string().trim().max(128).optional(),
  })
  .strict();

const iptablesReplaceSchema = iptablesRuleSchema.extend({
  position: z.number().int().min(1).max(10_000),
});

const iptablesDeleteSchema = z
  .object({
    family: z.enum(['ipv4', 'ipv6']).default('ipv4'),
    table: z.enum(IPTABLES_TABLES).default('filter'),
    chain: z.string().trim().min(1).max(64),
    position: z.number().int().min(1).max(10_000),
  })
  .strict();

const iptablesMoveSchema = z
  .object({
    family: z.enum(['ipv4', 'ipv6']).default('ipv4'),
    table: z.enum(IPTABLES_TABLES).default('filter'),
    chain: z.string().trim().min(1).max(64),
    fromPosition: z.number().int().min(1).max(10_000),
    toPosition: z.number().int().min(1).max(10_000),
  })
  .strict();

const iptablesPolicySchema = z
  .object({
    family: z.enum(['ipv4', 'ipv6']).default('ipv4'),
    table: z.enum(IPTABLES_TABLES).default('filter'),
    chain: z.enum(['INPUT', 'FORWARD', 'OUTPUT', 'PREROUTING', 'POSTROUTING']),
    policy: z.enum(['ACCEPT', 'DROP']),
  })
  .strict();

const nftRuleSchema = z
  .object({
    family: z.enum(['ip', 'ip6', 'inet']),
    table: z.string().trim().min(1).max(64),
    chain: z.string().trim().min(1).max(64),
    action: z.enum(['accept', 'drop', 'reject', 'return']),
    protocol: z.enum(['tcp', 'udp', 'icmp', 'icmpv6']).optional(),
    source: z.string().trim().max(64).optional(),
    destination: z.string().trim().max(64).optional(),
    destinationPort: z.string().trim().max(16).optional(),
    inInterface: z.string().trim().max(32).optional(),
    outInterface: z.string().trim().max(32).optional(),
    ctstate: z.string().trim().max(64).optional(),
    comment: z.string().trim().max(128).optional(),
  })
  .strict();

const nftDeleteSchema = z
  .object({
    family: z.enum(['ip', 'ip6', 'inet']),
    table: z.string().trim().min(1).max(64),
    chain: z.string().trim().min(1).max(64),
    handle: z.number().int().min(1),
  })
  .strict();

const idParamSchema = z.object({
  id: z.string().uuid(),
});

function readFirewallToken(request: FastifyRequest): string | undefined {
  const header = request.headers['x-firewall-token'];
  return typeof header === 'string' && header.trim() ? header.trim() : undefined;
}

function toDiscoveryResponse(discovery: FirewallDiscoveryResponse['ufw'] extends never ? never : Awaited<ReturnType<typeof runFirewallMutation>>['discovery']): FirewallDiscoveryResponse {
  return {
    ...discovery,
    bridgeConnected: true,
    bridgeError: null,
  };
}

export async function registerFirewallRoutes(app: FastifyInstance): Promise<void> {
  const twoFactor = new FirewallTwoFactorService();
  app.authService.onSessionRevoked((sessionId) => {
    twoFactor.revokeSession(sessionId);
  });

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
      return twoFactor.getStatus(
        request.user?.sessionId ?? '',
        config.firewallTwoFactorEmail,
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
      return twoFactor.sendCode(
        request.user?.sessionId ?? '',
        config.firewallTwoFactorEmail,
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
    '/api/firewall/discover',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    },
    async () => discoverFirewall(),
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
    async (request) => {
      const res = await runFirewallMutation({ action: 'enable' });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'ufw.enable',
        backend: 'ufw',
        summary: 'Enabled UFW firewall',
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.post(
    '/api/firewall/reload',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const res = await runFirewallMutation({ action: 'reload' });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'ufw.reload',
        backend: 'ufw',
        summary: 'Reloaded UFW rules',
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.patch(
    '/api/firewall/defaults',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(defaultsSchema, request.body, 'Firewall defaults');
      const res = await runFirewallMutation({ action: 'set_defaults', payload });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'ufw.defaults',
        backend: 'ufw',
        summary: `Updated UFW defaults: ${JSON.stringify(payload)}`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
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
      const res = await runFirewallMutation({ action: 'add_rule', payload });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'ufw.add_rule',
        backend: 'ufw',
        summary: `Added UFW ${payload.action} ${payload.direction} rule (${payload.port || payload.appProfile || payload.from || 'custom'})`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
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
      const res = await runFirewallMutation({ action: 'delete_rule', payload: { number } });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'ufw.delete_rule',
        backend: 'ufw',
        summary: `Deleted UFW rule #${number}`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.post(
    '/api/firewall/iptables/rules',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(iptablesRuleSchema, request.body, 'iptables rule');
      const res = await runFirewallMutation({ action: 'iptables_add_rule', payload });
      const warnings =
        payload.chain.startsWith('DOCKER') && payload.chain !== 'DOCKER-USER'
          ? [`Modified Docker-managed chain ${payload.chain}`]
          : [];
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'iptables.add_rule',
        backend: payload.family === 'ipv6' ? 'ip6tables' : 'iptables',
        summary: `Added ${payload.action} rule to ${payload.table}/${payload.chain} (${payload.protocol}${payload.destinationPort ? `:${payload.destinationPort}` : ''})`,
        warnings,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.patch(
    '/api/firewall/iptables/rules',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(iptablesReplaceSchema, request.body, 'iptables rule');
      const res = await runFirewallMutation({ action: 'iptables_replace_rule', payload });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'iptables.replace_rule',
        backend: payload.family === 'ipv6' ? 'ip6tables' : 'iptables',
        summary: `Replaced rule #${payload.position} in ${payload.table}/${payload.chain} -> ${payload.action}`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.delete(
    '/api/firewall/iptables/rules',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(iptablesDeleteSchema, request.body, 'iptables delete');
      const res = await runFirewallMutation({ action: 'iptables_delete_rule', payload });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'iptables.delete_rule',
        backend: payload.family === 'ipv6' ? 'ip6tables' : 'iptables',
        summary: `Deleted rule #${payload.position} from ${payload.table}/${payload.chain}`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.post(
    '/api/firewall/iptables/rules/move',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(iptablesMoveSchema, request.body, 'iptables move');
      const res = await runFirewallMutation({ action: 'iptables_move_rule', payload });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'iptables.move_rule',
        backend: payload.family === 'ipv6' ? 'ip6tables' : 'iptables',
        summary: `Moved rule #${payload.fromPosition} -> #${payload.toPosition} in ${payload.table}/${payload.chain}`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.patch(
    '/api/firewall/iptables/policy',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(iptablesPolicySchema, request.body, 'iptables policy');
      const res = await runFirewallMutation({ action: 'iptables_set_policy', payload });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'iptables.set_policy',
        backend: payload.family === 'ipv6' ? 'ip6tables' : 'iptables',
        summary: `Set ${payload.table}/${payload.chain} default policy to ${payload.policy}`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.post(
    '/api/firewall/nft/rules',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(nftRuleSchema, request.body, 'nftables rule');
      const res = await runFirewallMutation({ action: 'nft_add_rule', payload });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'nft.add_rule',
        backend: 'nftables',
        summary: `Added nft ${payload.action} rule in ${payload.family}/${payload.table}/${payload.chain}`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.delete(
    '/api/firewall/nft/rules',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request) => {
      const payload = parseInput(nftDeleteSchema, request.body, 'nftables delete');
      const res = await runFirewallMutation({ action: 'nft_delete_rule', payload });
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'nft.delete_rule',
        backend: 'nftables',
        summary: `Deleted nft rule handle ${payload.handle} from ${payload.family}/${payload.table}/${payload.chain}`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );

  app.get(
    '/api/firewall/audit',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async () => listFirewallAuditLogs(),
  );

  app.post(
    '/api/firewall/audit/:id/restore',
    {
      preHandler: requireFirewall2FA,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { id } = parseInput(idParamSchema, request.params, 'Audit ID');
      const snapshot = await getFirewallSnapshotById(id);
      const res = await runFirewallMutation({ action: 'restore_snapshot', payload: snapshot });
      await markFirewallAuditRestored(id);
      await recordFirewallAudit({
        actor: request.user?.username ?? 'admin',
        action: 'snapshot.restore',
        backend: 'iptables',
        summary: `Restored firewall snapshot from audit ${id.slice(0, 8)}`,
        snapshotBefore: res.snapshotBefore,
      });
      return toDiscoveryResponse(res.discovery);
    },
  );
}
