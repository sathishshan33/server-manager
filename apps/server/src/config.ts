import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function findUp(start: string, predicate: (dir: string) => boolean): string | null {
  let current = path.resolve(start);
  for (let depth = 0; depth < 8; depth += 1) {
    if (predicate(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function isServerManagerRoot(dir: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      name?: string;
    };
    return pkg.name === 'server-manager';
  } catch {
    return false;
  }
}

function isServerRoot(dir: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      name?: string;
    };
    return pkg.name === '@server-manager/server';
  } catch {
    return false;
  }
}

/**
 * Load .env from the repo root and from the working directory without
 * overwriting variables supplied by systemd / the shell.
 */
function loadEnvironment(repoRoot: string | null, serverRoot: string | null): void {
  const candidates = [
    process.cwd() ? path.join(process.cwd(), '.env') : null,
    process.cwd() ? path.join(process.cwd(), '.env.local') : null,
    repoRoot ? path.join(repoRoot, '.env') : null,
    repoRoot ? path.join(repoRoot, '.env.local') : null,
    serverRoot ? path.join(serverRoot, '.env') : null,
  ].filter((file): file is string => Boolean(file));
  for (const file of new Set(candidates)) {
    if (existsSync(file)) dotenv.config({ path: file, quiet: true });
  }
}

const repoRoot =
  findUp(__dirname, isServerManagerRoot) ?? findUp(process.cwd(), isServerManagerRoot) ?? process.cwd();
const serverRoot =
  findUp(__dirname, isServerRoot) ?? path.resolve(repoRoot, 'apps/server');
loadEnvironment(repoRoot, serverRoot);

function booleanString(defaultValue: boolean) {
  return z.preprocess(
    (value) => (value === undefined || value === '' ? String(defaultValue) : value),
    z.enum(['true', 'false', '1', '0']).transform((value) => value === 'true' || value === '1'),
  );
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  SERVER_MANAGER_HOST: z.string().min(1).default('127.0.0.1'),
  SERVER_MANAGER_PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  SERVER_MANAGER_DATABASE_URL: z
    .string()
    .min(1, 'Set SERVER_MANAGER_DATABASE_URL (mysql://user:pass@127.0.0.1:3306/server_manager)'),
  SERVER_MANAGER_DATABASE_SSL: booleanString(false),
  SERVER_MANAGER_ADMIN_USERNAME: z.string().min(1).default('admin'),
  SERVER_MANAGER_ADMIN_PASSWORD_HASH: z
    .string()
    .regex(/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/, 'SERVER_MANAGER_ADMIN_PASSWORD_HASH must be a bcrypt hash'),
  SERVER_MANAGER_SESSION_SECRET: z
    .string()
    .min(32, 'SERVER_MANAGER_SESSION_SECRET must be at least 32 characters'),
  SERVER_MANAGER_ENCRYPTION_KEY: z
    .string()
    .refine((value) => {
      if (/^[0-9a-fA-F]{64}$/.test(value)) return true;
      const decoded = Buffer.from(value, 'base64');
      return (
        decoded.length === 32 &&
        decoded.toString('base64').replace(/=+$/, '') === value.replace(/=+$/, '')
      );
    }, 'SERVER_MANAGER_ENCRYPTION_KEY must be 32 bytes, hex or base64 encoded'),
  SERVER_MANAGER_PROJECTS_ROOT: z.string().default('$HOME/Server'),
  SERVER_MANAGER_DATA_DIR: z.string().default('$HOME/.local/share/server-manager'),
  SERVER_MANAGER_SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(168),
  SERVER_MANAGER_COOKIE_SECURE: booleanString(false),
  SERVER_MANAGER_SHUTDOWN_MODE: z.enum(['preserve', 'stop']).default('preserve'),
  SERVER_MANAGER_AUTO_MIGRATE: booleanString(true),
  SERVER_MANAGER_ALLOW_LOCAL_REPOS: booleanString(false),
  SERVER_MANAGER_LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  SERVER_MANAGER_TRUST_PROXY: booleanString(false),
  SERVER_MANAGER_GIT_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(3_600_000).default(300_000),
  SERVER_MANAGER_COMMAND_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(7_200_000).default(1_800_000),
  SERVER_MANAGER_LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(14),
  SERVER_MANAGER_LOG_MAX_FILE_BYTES: z.coerce.number().int().min(1024 * 64).default(10 * 1024 * 1024),
  SERVER_MANAGER_LOG_MAX_FILES: z.coerce.number().int().min(1).max(100).default(5),
  SERVER_MANAGER_METRICS_RETENTION_HOURS: z.coerce.number().int().min(1).max(24 * 90).default(72),
  SERVER_MANAGER_DEFAULT_STOP_TIMEOUT_MS: z.coerce.number().int().min(500).max(120_000).default(10_000),
  SERVER_MANAGER_UPTIME_ENABLED: booleanString(true),
  SERVER_MANAGER_UPTIME_INTERVAL_SECONDS: z.coerce.number().int().min(30).max(86_400).default(60),
  SERVER_MANAGER_UPTIME_ENDPOINT: z.string().max(2048).default(''),
  SERVER_MANAGER_UPTIME_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(10_000),
  SERVER_MANAGER_WEB_DIST: z.string().optional(),
  SERVER_MANAGER_UFW_SOCKET: z.string().min(1).default('/run/server-manager-ufw/ufw.sock'),
  SERVER_MANAGER_FIREWALL_2FA_EMAIL: z
    .union([z.literal(''), z.string().trim().email().max(320)])
    .default(''),
  SERVER_MANAGER_SMTP_HOST: z.string().trim().default(''),
  SERVER_MANAGER_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SERVER_MANAGER_SMTP_SECURE: booleanString(false),
  SERVER_MANAGER_SMTP_USER: z.string().trim().default(''),
  SERVER_MANAGER_SMTP_PASS: z.string().default(''),
  SERVER_MANAGER_SMTP_FROM: z.string().trim().default(''),
  SERVER_MANAGER_CF_ACCOUNT_ID: z.string().trim().default(''),
  SERVER_MANAGER_CF_TUNNEL_ID: z.string().trim().default(''),
  SERVER_MANAGER_CF_API_TOKEN: z.string().trim().default(''),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `  • ${issue.path.join('.')}: ${issue.message}`)
    .join('\n');
  // Never print secret values, only the variable names and validation feedback.
  throw new Error(`Invalid Server-manager environment configuration:\n${details}`);
}

const env = parsed.data;

export function expandHome(input: string): string {
  let expanded = input.trim();
  if (expanded === '~') expanded = homedir();
  else if (expanded.startsWith('~/')) expanded = path.join(homedir(), expanded.slice(2));
  expanded = expanded
    .replace(/^\$HOME(?=\/|$)/, homedir())
    .replace(/^\$\{HOME\}(?=\/|$)/, homedir());
  return path.resolve(expanded);
}

export const config = {
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  host: env.SERVER_MANAGER_HOST,
  port: env.SERVER_MANAGER_PORT,
  databaseUrl: env.SERVER_MANAGER_DATABASE_URL,
  databaseSsl: env.SERVER_MANAGER_DATABASE_SSL,
  adminUsername: env.SERVER_MANAGER_ADMIN_USERNAME,
  adminPasswordHash: env.SERVER_MANAGER_ADMIN_PASSWORD_HASH,
  sessionSecret: env.SERVER_MANAGER_SESSION_SECRET,
  encryptionKey: env.SERVER_MANAGER_ENCRYPTION_KEY,
  projectsRoot: expandHome(env.SERVER_MANAGER_PROJECTS_ROOT),
  dataDir: expandHome(env.SERVER_MANAGER_DATA_DIR),
  sessionTtlHours: env.SERVER_MANAGER_SESSION_TTL_HOURS,
  cookieSecure: env.SERVER_MANAGER_COOKIE_SECURE,
  shutdownMode: env.SERVER_MANAGER_SHUTDOWN_MODE,
  autoMigrate: env.SERVER_MANAGER_AUTO_MIGRATE,
  allowLocalRepos: env.SERVER_MANAGER_ALLOW_LOCAL_REPOS,
  logLevel: env.SERVER_MANAGER_LOG_LEVEL,
  trustProxy: env.SERVER_MANAGER_TRUST_PROXY,
  gitTimeoutMs: env.SERVER_MANAGER_GIT_TIMEOUT_MS,
  commandTimeoutMs: env.SERVER_MANAGER_COMMAND_TIMEOUT_MS,
  logRetentionDays: env.SERVER_MANAGER_LOG_RETENTION_DAYS,
  logMaxFileBytes: env.SERVER_MANAGER_LOG_MAX_FILE_BYTES,
  logMaxFiles: env.SERVER_MANAGER_LOG_MAX_FILES,
  metricsRetentionHours: env.SERVER_MANAGER_METRICS_RETENTION_HOURS,
  defaultStopTimeoutMs: env.SERVER_MANAGER_DEFAULT_STOP_TIMEOUT_MS,
  uptime: {
    enabled: env.SERVER_MANAGER_UPTIME_ENABLED,
    intervalSeconds: env.SERVER_MANAGER_UPTIME_INTERVAL_SECONDS,
    endpoint: env.SERVER_MANAGER_UPTIME_ENDPOINT,
    timeoutMs: env.SERVER_MANAGER_UPTIME_TIMEOUT_MS,
  },
  repoRoot,
  serverRoot,
  migrationsFolder: path.join(serverRoot, 'drizzle'),
  webDist: expandHome(env.SERVER_MANAGER_WEB_DIST ?? path.join(repoRoot, 'apps/web/dist')),
  logDir: path.join(expandHome(env.SERVER_MANAGER_DATA_DIR), 'logs'),
  runDir: path.join(expandHome(env.SERVER_MANAGER_DATA_DIR), 'run'),
  tmpDir: path.join(expandHome(env.SERVER_MANAGER_DATA_DIR), 'tmp'),
  ufwSocketPath: env.SERVER_MANAGER_UFW_SOCKET,
  firewallTwoFactorEmail: env.SERVER_MANAGER_FIREWALL_2FA_EMAIL,
  smtp: {
    host: env.SERVER_MANAGER_SMTP_HOST,
    port: env.SERVER_MANAGER_SMTP_PORT,
    secure: env.SERVER_MANAGER_SMTP_SECURE,
    user: env.SERVER_MANAGER_SMTP_USER,
    pass: env.SERVER_MANAGER_SMTP_PASS,
    from: env.SERVER_MANAGER_SMTP_FROM || env.SERVER_MANAGER_SMTP_USER || 'noreply@localhost',
  },
  cloudflare: {
    accountId: env.SERVER_MANAGER_CF_ACCOUNT_ID,
    tunnelId: env.SERVER_MANAGER_CF_TUNNEL_ID,
    apiToken: env.SERVER_MANAGER_CF_API_TOKEN,
  },
  version: '0.1.0',
  startedAt: new Date(),
} as const;

export type ServerManagerConfig = typeof config;
