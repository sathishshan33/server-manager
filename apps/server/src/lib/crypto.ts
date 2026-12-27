import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { config } from '../config.js';
import { ValidationError } from './errors.js';

let cachedKey: Buffer | null = null;

function encryptionKey(): Buffer {
  if (cachedKey) return cachedKey;
  const hex = /^[0-9a-fA-F]{64}$/.test(config.encryptionKey);
  const key = Buffer.from(config.encryptionKey, hex ? 'hex' : 'base64');
  if (key.length !== 32) throw new Error('SERVER_MANAGER_ENCRYPTION_KEY must decode to 32 bytes');
  cachedKey = key;
  return key;
}

/** AES-256-GCM authenticated encryption for secrets at rest. */
export function encryptJson(value: Record<string, string>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptJson(payload: string): Record<string, string> {
  if (!payload) return {};
  const [version, ivPart, tagPart, dataPart] = payload.split('.');
  if (version !== 'v1' || !ivPart || !tagPart || !dataPart) {
    throw new Error('Stored environment variables have an unsupported format');
  }
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey(),
      Buffer.from(ivPart, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(dataPart, 'base64url')),
      decipher.final(),
    ]);
    const parsed: unknown = JSON.parse(plaintext.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    throw new Error(
      'Unable to decrypt project environment variables. Check that SERVER_MANAGER_ENCRYPTION_KEY has not changed.',
    );
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function newId(): string {
  return randomUUID();
}

export function secureCompare(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

const RESERVED_ENV_KEYS = new Set([
  'SERVER_MANAGER_MANAGED',
  'SERVER_MANAGER_PROJECT_ID',
  'SERVER_MANAGER_SESSION_ID',
  'SERVER_MANAGER_VERSION',
]);

export function validateEnvironmentVariables(
  input: Record<string, string> | undefined | null,
): Record<string, string> {
  if (!input) return {};
  const entries = Object.entries(input);
  if (entries.length > 100) {
    throw new ValidationError('A project can have at most 100 environment variables');
  }
  let total = 0;
  const result: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || key.length > 128) {
      throw new ValidationError(`Invalid environment variable name: ${key}`);
    }
    if (RESERVED_ENV_KEYS.has(key)) {
      throw new ValidationError(`${key} is reserved by Server-manager and cannot be overridden`);
    }
    if (typeof value !== 'string' || value.length > 16_384) {
      throw new ValidationError(`Environment variable ${key} is too large`);
    }
    total += key.length + value.length;
    result[key] = value;
  }
  if (total > 131_072) {
    throw new ValidationError('Environment variables exceed the 128 KiB limit');
  }
  return result;
}

/** Mask old values if the UI submits the placeholder unchanged. */
export function mergeMaskedEnvironment(
  previous: Record<string, string>,
  incoming: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming)) {
    if (value === '••••••••' && key in previous) merged[key] = previous[key] ?? '';
    else merged[key] = value;
  }
  return validateEnvironmentVariables(merged);
}

/** Remove configured secret values from log text before storage or streaming. */
export function redactSecrets(text: string, secrets: Iterable<string>): string {
  let output = text;
  const values = [...new Set([...secrets].filter((secret) => secret.length >= 4))];
  for (const secret of values) {
    output = output.split(secret).join('[redacted]');
  }
  return output;
}
