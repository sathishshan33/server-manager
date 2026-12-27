import { randomInt, timingSafeEqual } from 'node:crypto';
import type {
  FirewallTwoFactorSendResponse,
  FirewallTwoFactorStatusResponse,
  FirewallTwoFactorVerifyResponse,
} from '@server-manager/shared';
import { hashToken, newSessionToken } from '../../lib/crypto.js';
import { AppError, UnauthorizedError, ValidationError } from '../../lib/errors.js';
import { isSmtpConfigured, sendFirewallTwoFactorEmail } from '../../lib/mailer.js';

const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const RESEND_COOLDOWN_MS = 30 * 1000;
const UNLOCK_TTL_MS = 10 * 60 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;

interface PendingChallenge {
  codeHash: string;
  expiresAt: number;
  resendAvailableAt: number;
  attempts: number;
}

interface UnlockGrant {
  sessionId: string;
  expiresAt: number;
}

export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '***';
  const visible = local.length <= 2 ? local[0] ?? '*' : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export class FirewallTwoFactorService {
  private challenges = new Map<string, PendingChallenge>();
  private tokens = new Map<string, UnlockGrant>();

  private prune(): void {
    const now = Date.now();
    for (const [sessionId, challenge] of this.challenges) {
      if (challenge.expiresAt <= now) this.challenges.delete(sessionId);
    }
    for (const [tokenHash, grant] of this.tokens) {
      if (grant.expiresAt <= now) this.tokens.delete(tokenHash);
    }
  }

  getStatus(
    sessionId: string,
    configuredEmail: string,
    tokenHeader?: string,
  ): FirewallTwoFactorStatusResponse {
    this.prune();
    const now = Date.now();
    const trimmedEmail = configuredEmail.trim();
    const challenge = this.challenges.get(sessionId);

    let unlockExpiresAt: number | null = null;
    if (tokenHeader) {
      const grant = this.tokens.get(hashToken(tokenHeader));
      if (grant && grant.sessionId === sessionId && grant.expiresAt > now) {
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

  async sendCode(sessionId: string, configuredEmail: string): Promise<FirewallTwoFactorSendResponse> {
    this.prune();
    const email = configuredEmail.trim();
    if (!email) {
      throw new ValidationError(
        'Firewall 2FA email is not configured. Set SERVER_MANAGER_FIREWALL_2FA_EMAIL in .env and restart server-manager.',
      );
    }

    const now = Date.now();
    const existing = this.challenges.get(sessionId);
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

    await sendFirewallTwoFactorEmail(email, code);

    this.challenges.set(sessionId, {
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

  verifyCode(sessionId: string, code: string): FirewallTwoFactorVerifyResponse {
    this.prune();
    const now = Date.now();
    const challenge = this.challenges.get(sessionId);
    if (!challenge || challenge.expiresAt <= now) {
      this.challenges.delete(sessionId);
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
        this.challenges.delete(sessionId);
        throw new UnauthorizedError('Too many invalid attempts. Request a new 6-digit code.');
      }
      throw new UnauthorizedError('Invalid 6-digit verification code');
    }

    this.challenges.delete(sessionId);
    const token = newSessionToken();
    const expiresAt = now + UNLOCK_TTL_MS;
    this.tokens.set(hashToken(token), { sessionId, expiresAt });

    return {
      token,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  verifyToken(sessionId: string, token: string | undefined): boolean {
    if (!token) return false;
    this.prune();
    const grant = this.tokens.get(hashToken(token));
    if (!grant) return false;
    if (grant.expiresAt <= Date.now() || grant.sessionId !== sessionId) return false;
    return true;
  }

  revokeToken(sessionId: string, token: string | undefined): void {
    if (!token) return;
    const key = hashToken(token);
    const grant = this.tokens.get(key);
    if (grant && grant.sessionId === sessionId) {
      this.tokens.delete(key);
    }
  }

  revokeSession(sessionId: string): void {
    this.challenges.delete(sessionId);
    for (const [key, grant] of this.tokens) {
      if (grant.sessionId === sessionId) {
        this.tokens.delete(key);
      }
    }
  }
}
