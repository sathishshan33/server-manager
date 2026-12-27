import { asc, eq, inArray, lt } from 'drizzle-orm';
import type { AuthSession } from '../../types/internal.js';
import { db } from '../../db/client.js';
import { authSessions } from '../../db/schema.js';
import { newId } from '../../lib/crypto.js';

export async function createAuthSession(input: {
  tokenHash: string;
  username: string;
  expiresAt: Date;
}): Promise<void> {
  await db.insert(authSessions).values({
    id: newId(),
    tokenHash: input.tokenHash,
    username: input.username,
    expiresAt: input.expiresAt,
    lastSeenAt: new Date(),
  });
}

export async function findAuthSession(tokenHash: string): Promise<AuthSession | null> {
  const [row] = await db
    .select()
    .from(authSessions)
    .where(eq(authSessions.tokenHash, tokenHash))
    .limit(1);
  return row ?? null;
}

export async function findAuthSessionById(sessionId: string): Promise<AuthSession | null> {
  const [row] = await db
    .select()
    .from(authSessions)
    .where(eq(authSessions.id, sessionId))
    .limit(1);
  return row ?? null;
}

export async function touchAuthSession(tokenHash: string): Promise<void> {
  await db
    .update(authSessions)
    .set({ lastSeenAt: new Date() })
    .where(eq(authSessions.tokenHash, tokenHash));
}

export async function deleteAuthSession(tokenHash: string): Promise<void> {
  await db.delete(authSessions).where(eq(authSessions.tokenHash, tokenHash));
}

export async function deleteExpiredAuthSessions(): Promise<void> {
  await db.delete(authSessions).where(lt(authSessions.expiresAt, new Date()));
}

export async function pruneUserAuthSessions(
  username: string,
  maxActiveSessions = 25,
): Promise<void> {
  await deleteExpiredAuthSessions();
  const rows = await db
    .select({ id: authSessions.id })
    .from(authSessions)
    .where(eq(authSessions.username, username))
    .orderBy(asc(authSessions.lastSeenAt));
  if (rows.length <= maxActiveSessions) return;
  const excessIds = rows.slice(0, rows.length - maxActiveSessions).map((r) => r.id);
  if (excessIds.length > 0) {
    await db.delete(authSessions).where(inArray(authSessions.id, excessIds));
  }
}
