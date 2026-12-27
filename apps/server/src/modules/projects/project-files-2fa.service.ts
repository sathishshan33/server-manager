import { randomInt, timingSafeEqual } from 'node:crypto';
import type {
  ProjectFilesUnlockSendResponse,
  ProjectFilesUnlockStatusResponse,
  ProjectFilesUnlockVerifyResponse,
} from '@server-manager/shared';
import { hashToken, newSessionToken } from '../../lib/crypto.js';
import { AppError, UnauthorizedError, ValidationError } from '../../lib/errors.js';
import { isSmtpConfigured, sendProjectFilesTwoFactorEmail } from '../../lib/mailer.js';
import { maskEmail } from '../firewall/firewall-2fa.service.js';

const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const RESEND_COOLDOWN_MS = 30 * 1000;
const UNLOCK_TTL_MS = 5 * 60 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;

interface PendingChallenge {
  sessionId: string;
  projectId: string;
  codeHash: string;
  expiresAt: number;
  resendAvailableAt: number;
  attempts: number;
}

interface UnlockGrant {
  sessionId: string;
  projectId: string;
  expiresAt: number;
}

function challengeKey(sessionId: string, projectId: string): string {
  return `${sessionId}:${projectId}`;
}

export class ProjectFilesTwoFactorService {
  private challenges = new Map<string, PendingChallenge>();
  private tokens = new Map<string, UnlockGrant>();

  private prune(): void {
    const now = Date.now();
    for (const [key, challenge] of this.challenges) {
      if (challenge.expiresAt <= now) this.challenges.delete(key);
    }
    for (const [tokenHash, grant] of this.tokens) {
      if (grant.expiresAt <= now) this.tokens.delete(tokenHash);
    }
  }

  getStatus(
    sessionId: string,
    projectId: string,
    configuredEmail: string,
    tokenHeader?: string,
  ): ProjectFilesUnlockStatusResponse {
    this.prune();
    const now = Date.now();
    const trimmedEmail = configuredEmail.trim();
    const challenge = this.challenges.get(challengeKey(sessionId, projectId));

    let unlockExpiresAt: number | null = null;
    if (tokenHeader) {
      const grant = this.tokens.get(hashToken(tokenHeader));
      if (
        grant &&
        grant.sessionId === sessionId &&
        grant.projectId === projectId &&
        grant.expiresAt > now
      ) {
        unlockExpiresAt = grant.expiresAt;
      }
    }

    return {
      configuredEmail: trimmedEmail ? maskEmail(trimmedEmail) : null,
      smtpConfigured: isSmtpConfigured(),
      unlocked: unlockExpiresAt !== null,
      unlockExpiresAt: unlockExpiresAt ? new Date(unlockExpiresAt).toISOString() : null,
      challengePending: Boolean(challenge && challenge.expiresAt > now),
      challengeExpiresAt:
        challenge && challenge.expiresAt > now ? new Date(challenge.expiresAt).toISOString() : null,
      resendAvailableAt:
        challenge && challenge.expiresAt > now
          ? new Date(challenge.resendAvailableAt).toISOString()
          : null,
    };
  }

  async sendCode(
    sessionId: string,
    projectId: string,
    projectName: string,
    configuredEmail: string,
  ): Promise<ProjectFilesUnlockSendResponse> {
    this.prune();
    const email = configuredEmail.trim();
    if (!email) {
      throw new ValidationError(
        '2FA email is not configured. Set SERVER_MANAGER_FIREWALL_2FA_EMAIL in .env and restart server-manager.',
      );
    }

    const now = Date.now();
    const key = challengeKey(sessionId, projectId);
    const existing = this.challenges.get(key);
    if (existing && existing.expiresAt > now && existing.resendAvailableAt > now) {
      const waitSeconds = Math.ceil((existing.resendAvailableAt - now) / 1000);
      throw new AppError(`Please wait ${waitSeconds}s before requesting a new code`, {
        statusCode: 429,
        code: 'resend_cooldown',
      });
    }

    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const expiresAt = now + CHALLENGE_TTL_MS;
    const resendAvailableAt = now + RESEND_COOLDOWN_MS;

    await sendProjectFilesTwoFactorEmail(email, code, projectName);

    this.challenges.set(key, {
      sessionId,
      projectId,
      codeHash: hashToken(code),
      expiresAt,
      resendAvailableAt,
      attempts: 0,
    });

    return {
      maskedEmail: maskEmail(email),
      expiresAt: new Date(expiresAt).toISOString(),
      resendAvailableAt: new Date(resendAvailableAt).toISOString(),
    };
  }

  verifyCode(
    sessionId: string,
    projectId: string,
    code: string,
  ): ProjectFilesUnlockVerifyResponse {
    this.prune();
    const now = Date.now();
    const key = challengeKey(sessionId, projectId);
    const challenge = this.challenges.get(key);
    if (!challenge || challenge.expiresAt <= now) {
      this.challenges.delete(key);
      throw new UnauthorizedError('Verification code expired or not requested. Send a new code.');
    }

    const normalized = code.trim();
    if (!/^\d{6}$/.test(normalized)) {
      throw new ValidationError('Enter a valid 6-digit verification code');
    }

    const expected = Buffer.from(challenge.codeHash, 'hex');
    const actual = Buffer.from(hashToken(normalized), 'hex');
    const matches = expected.length === actual.length && timingSafeEqual(expected, actual);

    if (!matches) {
      challenge.attempts += 1;
      if (challenge.attempts >= MAX_VERIFY_ATTEMPTS) {
        this.challenges.delete(key);
        throw new UnauthorizedError('Too many invalid attempts. Request a new 6-digit code.');
      }
      throw new UnauthorizedError('Invalid 6-digit verification code');
    }

    this.challenges.delete(key);
    const token = newSessionToken();
    const expiresAt = now + UNLOCK_TTL_MS;
    this.tokens.set(hashToken(token), { sessionId, projectId, expiresAt });

    return {
      token,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  verifyToken(sessionId: string, projectId: string, token: string | undefined): boolean {
    if (!token) return false;
    this.prune();
    const grant = this.tokens.get(hashToken(token));
    if (!grant) return false;
    if (grant.expiresAt <= Date.now()) return false;
    return grant.sessionId === sessionId && grant.projectId === projectId;
  }

  revokeToken(sessionId: string, projectId: string, token: string | undefined): void {
    this.challenges.delete(challengeKey(sessionId, projectId));
    if (!token) return;
    const key = hashToken(token);
    const grant = this.tokens.get(key);
    if (grant && grant.sessionId === sessionId && grant.projectId === projectId) {
      this.tokens.delete(key);
    }
  }

  revokeSession(sessionId: string): void {
    for (const [key, challenge] of this.challenges) {
      if (challenge.sessionId === sessionId) this.challenges.delete(key);
    }
    for (const [key, grant] of this.tokens) {
      if (grant.sessionId === sessionId) this.tokens.delete(key);
    }
  }
}
