import { isIP } from 'node:net';
import { z } from 'zod';
import {
  UFW_DIRECTIONS,
  UFW_LOGGING_LEVELS,
  UFW_POLICIES,
  UFW_PROTOCOLS,
  UFW_RULE_ACTIONS,
  type UfwBridgeRequest,
  type UfwDefaultsInput,
  type UfwLoggingLevel,
  type UfwPolicy,
  type UfwRule,
  type UfwRuleInput,
  type UfwStatusData,
} from '@server-manager/shared';

export class BridgeValidationError extends Error {
  readonly code = 'validation_error';
  readonly statusCode = 400;
}

const IFACE_REGEX = /^[a-zA-Z0-9_.:-]{1,32}$/;
const APP_PROFILE_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9 _.:+-]{0,63}$/;
const PORT_REGEX = /^(\d{1,5})(?::(\d{1,5}))?$/;

export function isValidAddressOrCidr(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.toLowerCase() === 'any') return true;
  const slashIndex = trimmed.indexOf('/');
  if (slashIndex === -1) {
    return isIP(trimmed) !== 0;
  }
  const ip = trimmed.slice(0, slashIndex);
  const prefixRaw = trimmed.slice(slashIndex + 1);
  if (!/^\d{1,3}$/.test(prefixRaw)) return false;
  const prefix = Number(prefixRaw);
  const family = isIP(ip);
  if (family === 4) return prefix >= 0 && prefix <= 32;
  if (family === 6) return prefix >= 0 && prefix <= 128;
  return false;
}

export function isValidPortOrRange(value: string): boolean {
  const match = PORT_REGEX.exec(value.trim());
  if (!match) return false;
  const start = Number(match[1]);
  if (!Number.isInteger(start) || start < 1 || start > 65535) return false;
  if (match[2] !== undefined) {
    const end = Number(match[2]);
    if (!Number.isInteger(end) || end < 1 || end > 65535 || start >= end) return false;
  }
  return true;
}

export const ufwRuleInputSchema = z
  .object({
    action: z.enum(UFW_RULE_ACTIONS),
    direction: z.enum(UFW_DIRECTIONS).default('in'),
    protocol: z.enum(UFW_PROTOCOLS).default('any'),
    port: z
      .string()
      .trim()
      .max(16)
      .optional()
      .refine((v) => !v || isValidPortOrRange(v), 'Port must be 1-65535 or start:end range'),
    from: z
      .string()
      .trim()
      .max(64)
      .optional()
      .refine((v) => !v || isValidAddressOrCidr(v), 'Invalid source IP or CIDR'),
    to: z
      .string()
      .trim()
      .max(64)
      .optional()
      .refine((v) => !v || isValidAddressOrCidr(v), 'Invalid destination IP or CIDR'),
    interfaceName: z
      .string()
      .trim()
      .max(32)
      .optional()
      .refine((v) => !v || IFACE_REGEX.test(v), 'Invalid network interface name'),
    appProfile: z
      .string()
      .trim()
      .max(64)
      .optional()
      .refine((v) => !v || APP_PROFILE_REGEX.test(v), 'Invalid application profile name'),
    comment: z
      .string()
      .trim()
      .max(128)
      .optional()
      .refine((v) => !v || !/[\r\n\0]/.test(v), 'Comment cannot contain newlines'),
    insertAt: z.number().int().min(1).max(10_000).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.appProfile && data.port) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['appProfile'],
        message: 'Cannot specify both a port and an application profile',
      });
    }
    if (data.appProfile && data.protocol !== 'any') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['protocol'],
        message: 'Protocol must be "any" when using an application profile',
      });
    }
    if (!data.appProfile && !data.port && !data.from && !data.to && !data.interfaceName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['port'],
        message: 'Specify at least a port, IP/CIDR, interface, or application profile',
      });
    }
  });

export const ufwDefaultsInputSchema = z
  .object({
    incoming: z.enum(UFW_POLICIES).optional(),
    outgoing: z.enum(UFW_POLICIES).optional(),
    routed: z.enum(UFW_POLICIES).optional(),
    logging: z.enum(UFW_LOGGING_LEVELS).optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.incoming !== undefined ||
      d.outgoing !== undefined ||
      d.routed !== undefined ||
      d.logging !== undefined,
    'At least one default policy or logging level must be provided',
  );

export const ufwBridgeRequestSchema = z.discriminatedUnion('action', [
  z.object({ id: z.string().min(1).max(128), action: z.literal('status') }),
  z.object({ id: z.string().min(1).max(128), action: z.literal('enable') }),
  z.object({ id: z.string().min(1).max(128), action: z.literal('disable') }),
  z.object({ id: z.string().min(1).max(128), action: z.literal('reload') }),
  z.object({ id: z.string().min(1).max(128), action: z.literal('reset') }),
  z.object({
    id: z.string().min(1).max(128),
    action: z.literal('set_defaults'),
    payload: ufwDefaultsInputSchema,
  }),
  z.object({
    id: z.string().min(1).max(128),
    action: z.literal('add_rule'),
    payload: ufwRuleInputSchema,
  }),
  z.object({
    id: z.string().min(1).max(128),
    action: z.literal('delete_rule'),
    payload: z.object({ number: z.number().int().min(1).max(10_000) }).strict(),
  }),
]);

export function parseBridgeRequest(raw: string): UfwBridgeRequest {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new BridgeValidationError('Invalid JSON request');
  }
  const parsed = ufwBridgeRequestSchema.safeParse(json);
  if (!parsed.success) {
    throw new BridgeValidationError(
      parsed.error.issues.map((i) => `${i.path.join('.') || 'request'}: ${i.message}`).join('; '),
    );
  }
  return parsed.data;
}

export function buildAddRuleArgs(input: UfwRuleInput): string[] {
  const args: string[] = [];
  if (input.insertAt !== undefined) {
    args.push('insert', String(input.insertAt));
  }
  args.push(input.action);
  args.push(input.direction);
  if (input.interfaceName) {
    args.push('on', input.interfaceName);
  }

  const from = input.from?.trim() || 'any';
  const to = input.to?.trim() || 'any';
  const hasExtended =
    Boolean(input.port) ||
    Boolean(input.appProfile) ||
    from !== 'any' ||
    to !== 'any' ||
    input.protocol !== 'any';

  if (hasExtended) {
    if (from !== 'any' || to !== 'any' || input.port || input.appProfile) {
      args.push('from', from);
      if (to !== 'any') {
        args.push('to', to);
      } else if (input.port || input.appProfile) {
        args.push('to', 'any');
      }
    }
    if (input.appProfile) {
      args.push('app', input.appProfile);
    } else {
      if (input.port) {
        args.push('port', input.port.trim());
      }
      if (input.protocol !== 'any') {
        args.push('proto', input.protocol);
      }
    }
  }

  if (input.comment && input.comment.trim()) {
    args.push('comment', input.comment.trim());
  }

  return args;
}

export function buildDefaultsCommands(input: UfwDefaultsInput): string[][] {
  const commands: string[][] = [];
  if (input.incoming) commands.push(['default', input.incoming, 'incoming']);
  if (input.outgoing) commands.push(['default', input.outgoing, 'outgoing']);
  if (input.routed) commands.push(['default', input.routed, 'routed']);
  if (input.logging) commands.push(['logging', input.logging]);
  return commands;
}

function normalizePolicy(raw: string | undefined): UfwPolicy | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === 'allow' || lower === 'deny' || lower === 'reject') return lower;
  return null;
}

function normalizeLogging(raw: string | undefined): UfwLoggingLevel | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === 'off') return 'off';
  const match = /^on\s*\((low|medium|high|full)\)$/i.exec(lower);
  if (match && match[1]) return match[1].toLowerCase() as UfwLoggingLevel;
  if (lower === 'low' || lower === 'medium' || lower === 'high' || lower === 'full') {
    return lower as UfwLoggingLevel;
  }
  return null;
}

export function parseUfwAppList(output: string): string[] {
  const profiles: string[] = [];
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('Available applications:')) continue;
    profiles.push(trimmed);
  }
  return profiles;
}

export function parseUfwNumberedRules(output: string): UfwRule[] {
  const rules: UfwRule[] = [];
  const lineRegex = /^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)(?:\s+(IN|OUT|FWD))?\s+(.+?)$/i;

  for (const rawLine of output.split('\n')) {
    const line = rawLine.trimEnd();
    const match = lineRegex.exec(line.trim());
    if (!match) continue;

    const num = Number(match[1]);
    let toPart = (match[2] ?? '').trim();
    const actionWord = (match[3] ?? '').toUpperCase();
    const dirWord = (match[4] ?? 'IN').toUpperCase();
    let fromPart = (match[5] ?? '').trim();

    let comment: string | null = null;
    const commentIdx = fromPart.indexOf(' # ');
    if (commentIdx !== -1) {
      comment = fromPart.slice(commentIdx + 3).trim() || null;
      fromPart = fromPart.slice(0, commentIdx).trim();
    } else {
      const trailingComment = /\s+#\s*(.+)$/.exec(fromPart);
      if (trailingComment && trailingComment[1]) {
        comment = trailingComment[1].trim() || null;
        fromPart = fromPart.slice(0, trailingComment.index).trim();
      }
    }

    // Strip trailing (out) marker if present
    fromPart = fromPart.replace(/\s+\(out\)$/i, '').trim();

    const ipv6 = /\(v6\)/i.test(toPart) || /\(v6\)/i.test(fromPart);

    let interfaceIn: string | null = null;
    let interfaceOut: string | null = null;
    const toIfaceMatch = /\bon\s+([a-zA-Z0-9_.:-]+)$/i.exec(toPart);
    if (toIfaceMatch && toIfaceMatch[1]) {
      if (dirWord === 'OUT') interfaceOut = toIfaceMatch[1];
      else interfaceIn = toIfaceMatch[1];
      toPart = toPart.slice(0, toIfaceMatch.index).trim();
    }
    const fromIfaceMatch = /\bon\s+([a-zA-Z0-9_.:-]+)$/i.exec(fromPart);
    if (fromIfaceMatch && fromIfaceMatch[1]) {
      if (dirWord === 'OUT') interfaceOut = fromIfaceMatch[1];
      else interfaceIn = fromIfaceMatch[1];
      fromPart = fromPart.slice(0, fromIfaceMatch.index).trim();
    }

    rules.push({
      number: num,
      to: toPart,
      action: actionWord,
      direction: dirWord === 'OUT' ? 'out' : 'in',
      from: fromPart,
      ipv6,
      interfaceIn,
      interfaceOut,
      comment,
      raw: line.trim(),
    });
  }

  return rules;
}

export function parseUfwStatus(
  verboseOutput: string,
  numberedOutput: string,
  appListOutput: string,
): UfwStatusData {
  const statusMatch = /^Status:\s*(active|inactive)/im.exec(verboseOutput);
  const active = (statusMatch?.[1]?.toLowerCase() ?? 'inactive') === 'active';

  const loggingMatch = /^Logging:\s*(.+)$/im.exec(verboseOutput);
  const logging = normalizeLogging(loggingMatch?.[1]?.trim());

  const defaultMatch = /^Default:\s*(.+)$/im.exec(verboseOutput);
  let defaultIncoming: UfwPolicy | null = null;
  let defaultOutgoing: UfwPolicy | null = null;
  let defaultRouted: UfwPolicy | null = null;

  if (defaultMatch && defaultMatch[1]) {
    const parts = defaultMatch[1].split(',');
    for (const part of parts) {
      const m = /(allow|deny|reject|disabled)\s*\((incoming|outgoing|routed)\)/i.exec(part);
      if (!m || !m[1] || !m[2]) continue;
      const policy = normalizePolicy(m[1]);
      const dir = m[2].toLowerCase();
      if (dir === 'incoming') defaultIncoming = policy;
      else if (dir === 'outgoing') defaultOutgoing = policy;
      else if (dir === 'routed') defaultRouted = policy;
    }
  }

  const rules = active ? parseUfwNumberedRules(numberedOutput) : [];
  const appProfiles = parseUfwAppList(appListOutput);

  return {
    installed: true,
    active,
    defaultIncoming,
    defaultOutgoing,
    defaultRouted,
    logging,
    rules,
    appProfiles,
    rawStatus: verboseOutput.trim(),
  };
}
