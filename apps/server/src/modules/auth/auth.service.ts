import bcrypt from 'bcryptjs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ProjectEnvUnlockResponse } from '@server-manager/shared';
import { config } from '../../config.js';
import { hashToken, newSessionToken, secureCompare } from '../../lib/crypto.js';
import { AppError, UnauthorizedError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import type { AuthenticatedUser } from '../../types/internal.js';
import {
  createAuthSession,
  deleteAuthSession,
  deleteExpiredAuthSessions,
  findAuthSession,
  findAuthSessionById,
  pruneUserAuthSessions,
  touchAuthSession,
} from './auth.repository.js';

export const SESSION_COOKIE = 'server-manager_session';
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const ENV_TOKEN_TTL_MS = 5 * 60 * 1000;

const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const MAX_TRACKED_AUTH_IPS = 4_096;

interface FailureRecord {
  count: number;
  windowStartedAt: number;
  lockedUntil: number;
}

export class AuthService {
  private cleanupTimer: NodeJS.Timeout | null = null;
  private envTokens = new Map<
    string,
    { projectId: string; sessionId: string; expiresAt: number }
  >();
  private authFailures = new Map<string, FailureRecord>();
  private sessionRevokeListeners = new Set<(sessionId: string) => void>();

  onSessionRevoked(listener: (sessionId: string) => void): () => void {
    this.sessionRevokeListeners.add(listener);
    return () => this.sessionRevokeListeners.delete(listener);
  }

  private notifySessionRevoked(sessionId: string): void {
    this.revokeEnvTokensForSession(sessionId);
    for (const listener of this.sessionRevokeListeners) {
      try {
        listener(sessionId);
      } catch {
        // Ignore listener errors during cleanup.
      }
    }
  }

  assertNotLockedOut(ip?: string): void {
    if (!ip) return;
    this.pruneAuthFailures();
    const record = this.authFailures.get(ip);
    if (!record) return;
    const now = Date.now();
    if (record.lockedUntil > now) {
      const retrySeconds = Math.ceil((record.lockedUntil - now) / 1000);
      throw new AppError(
        `Too many failed authentication attempts. Retry after ${retrySeconds}s.`,
        { statusCode: 429, code: 'auth_locked' },
      );
    }
  }

  recordAuthFailure(ip?: string): void {
    if (!ip) return;
    this.pruneAuthFailures();
    const now = Date.now();
    const existing = this.authFailures.get(ip);
    if (!existing || now - existing.windowStartedAt > FAILURE_WINDOW_MS) {
      if (this.authFailures.size >= MAX_TRACKED_AUTH_IPS) {
        const oldestKey = this.authFailures.keys().next().value;
        if (oldestKey !== undefined) this.authFailures.delete(oldestKey);
      }
      this.authFailures.set(ip, {
        count: 1,
        windowStartedAt: now,
        lockedUntil: 0,
      });
      return;
    }
    existing.count += 1;
    if (existing.count >= MAX_FAILED_ATTEMPTS) {
      existing.lockedUntil = now + LOCKOUT_DURATION_MS;
    }
  }

  clearAuthFailures(ip?: string): void {
    if (!ip) return;
    this.authFailures.delete(ip);
  }

  private pruneAuthFailures(): void {
    const now = Date.now();
    for (const [ip, record] of this.authFailures) {
      const expiredWindow = now - record.windowStartedAt > FAILURE_WINDOW_MS;
      const expiredLock = record.lockedUntil <= now;
      if (expiredWindow && expiredLock) {
        this.authFailures.delete(ip);
      }
    }
  }

  async authenticate(username: string, password: string, clientIp?: string): Promise<string> {
    this.assertNotLockedOut(clientIp);
    const usernameMatches = secureCompare(username, config.adminUsername);
    // Always run a bcrypt comparison so a wrong username and a wrong password
    // take a comparable amount of time.
    const validPassword = await bcrypt.compare(password, config.adminPasswordHash);
    if (!usernameMatches || !validPassword) {
      this.recordAuthFailure(clientIp);
      throw new UnauthorizedError('Invalid username or password');
    }
    this.clearAuthFailures(clientIp);
    const token = newSessionToken();
    const expiresAt = new Date(Date.now() + config.sessionTtlHours * 60 * 60 * 1000);
    await createAuthSession({
      tokenHash: hashToken(token),
      username: config.adminUsername,
      expiresAt,
    });
    await pruneUserAuthSessions(config.adminUsername).catch((error: unknown) =>
      logger.debug({ err: error }, 'failed to prune old user sessions'),
    );
    return token;
  }

  async verifyPassword(password: string, clientIp?: string): Promise<boolean> {
    this.assertNotLockedOut(clientIp);
    const ok = await bcrypt.compare(password, config.adminPasswordHash);
    if (!ok) this.recordAuthFailure(clientIp);
    else this.clearAuthFailures(clientIp);
    return ok;
  }

  issueEnvToken(projectId: string, sessionId: string): ProjectEnvUnlockResponse {
    this.pruneEnvTokens();
    const token = newSessionToken();
    const expiresAt = Date.now() + ENV_TOKEN_TTL_MS;
    this.envTokens.set(hashToken(token), { projectId, sessionId, expiresAt });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  verifyEnvToken(projectId: string, sessionId: string, token: string): boolean {
    const key = hashToken(token);
    const entry = this.envTokens.get(key);
    if (!entry) return false;
    if (entry.expiresAt <= Date.now()) {
      this.envTokens.delete(key);
      return false;
    }
    return entry.projectId === projectId && entry.sessionId === sessionId;
  }

  revokeEnvToken(token: string): void {
    this.envTokens.delete(hashToken(token));
  }

  revokeEnvTokensForSession(sessionId: string): void {
    for (const [key, entry] of this.envTokens) {
      if (entry.sessionId === sessionId) this.envTokens.delete(key);
    }
  }

  private pruneEnvTokens(): void {
    const now = Date.now();
    for (const [key, entry] of this.envTokens) {
      if (entry.expiresAt <= now) this.envTokens.delete(key);
    }
  }

  setSessionCookie(reply: FastifyReply, token: string): void {
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: config.cookieSecure,
      signed: true,
      maxAge: config.sessionTtlHours * 60 * 60,
    });
  }

  clearSessionCookie(reply: FastifyReply): void {
    reply.clearCookie(SESSION_COOKIE, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: config.cookieSecure,
    });
  }

  async isSessionActive(sessionId: string): Promise<boolean> {
    const session = await findAuthSessionById(sessionId);
    if (!session) return false;
    if (session.expiresAt.getTime() <= Date.now()) {
      await deleteAuthSession(session.tokenHash).catch(() => undefined);
      this.notifySessionRevoked(session.id);
      return false;
    }
    return true;
  }

  async resolveRequest(request: FastifyRequest): Promise<AuthenticatedUser | null> {
    const raw = request.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const unsigned = request.unsignCookie(raw);
    if (!unsigned.valid || !unsigned.value) return null;
    const tokenHash = hashToken(unsigned.value);
    const session = await findAuthSession(tokenHash);
    if (!session) return null;
    if (session.expiresAt.getTime() <= Date.now()) {
      await deleteAuthSession(tokenHash);
      this.notifySessionRevoked(session.id);
      return null;
    }
    if (Date.now() - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
      await touchAuthSession(tokenHash).catch((error: unknown) =>
        logger.debug({ err: error }, 'failed to touch auth session'),
      );
    }
    return { username: session.username, sessionId: session.id };
  }

  async logout(request: FastifyRequest): Promise<string | null> {
    const raw = request.cookies[SESSION_COOKIE];
    if (!raw) return null;
    const unsigned = request.unsignCookie(raw);
    if (unsigned.valid && unsigned.value) {
      const tokenHash = hashToken(unsigned.value);
      const existing = await findAuthSession(tokenHash).catch(() => null);
      await deleteAuthSession(tokenHash);
      const sessionId = existing?.id ?? request.user?.sessionId ?? null;
      if (sessionId) this.notifySessionRevoked(sessionId);
      return sessionId;
    }
    return null;
  }

  startCleanup(): void {
    this.cleanupTimer = setInterval(
      () => {
        this.pruneEnvTokens();
        this.pruneAuthFailures();
        void deleteExpiredAuthSessions().catch((error: unknown) =>
          logger.warn({ err: error }, 'failed to clean up expired auth sessions'),
        );
      },
      30 * 60 * 1000,
    );
    this.cleanupTimer.unref();
  }

  stopCleanup(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = null;
    this.envTokens.clear();
    this.authFailures.clear();
    this.sessionRevokeListeners.clear();
  }

  async requireUser(request: FastifyRequest): Promise<AuthenticatedUser> {
    const user = await this.resolveRequest(request);
    if (!user) throw new UnauthorizedError();
    return user;
  }
}

export async function requireAuth(request: FastifyRequest): Promise<void> {
  const auth = request.server.authService;
  request.user = await auth.requireUser(request);
}
