import { and, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import {
  processSessions,
  type ProcessSessionRow,
} from '../../db/schema.js';

export type ProcessStatus = 'starting' | 'running' | 'stopping' | 'stopped' | 'crashed' | 'lost';

export async function insertSession(row: {
  id: string;
  projectId: string;
  runnerId?: string | null;
  pid: number;
  processStartTime: string;
  command: string;
  sessionUuid: string;
  status: ProcessStatus;
  startedAt: Date;
}): Promise<void> {
  await db.insert(processSessions).values(row);
}

export async function setSessionRunning(id: string): Promise<void> {
  await db.update(processSessions).set({ status: 'running' }).where(eq(processSessions.id, id));
}

export async function finishSession(
  id: string,
  input: {
    status: 'stopped' | 'crashed' | 'lost';
    stoppedAt: Date;
    exitCode: number | null;
    exitSignal: string | null;
  },
): Promise<void> {
  await db.update(processSessions).set(input).where(eq(processSessions.id, id));
}

export async function getLatestSession(projectId: string): Promise<ProcessSessionRow | null> {
  const [row] = await db
    .select()
    .from(processSessions)
    .where(eq(processSessions.projectId, projectId))
    .orderBy(desc(processSessions.startedAt))
    .limit(1);
  return row ?? null;
}

export async function getLatestSessionForRunner(
  projectId: string,
  runnerId: string,
): Promise<ProcessSessionRow | null> {
  const [row] = await db
    .select()
    .from(processSessions)
    .where(and(eq(processSessions.projectId, projectId), eq(processSessions.runnerId, runnerId)))
    .orderBy(desc(processSessions.startedAt))
    .limit(1);
  return row ?? null;
}

/** Total recorded launches per project+runner, used to restore restart counts on boot. */
export async function countSessionsByProjectRunner(): Promise<Map<string, number>> {
  const rows = await db
    .select({
      projectId: processSessions.projectId,
      runnerId: processSessions.runnerId,
      value: count(),
    })
    .from(processSessions)
    .groupBy(processSessions.projectId, processSessions.runnerId);
  const map = new Map<string, number>();
  for (const row of rows) {
    if (!row.runnerId) continue;
    map.set(`${row.projectId}:${row.runnerId}`, Number(row.value));
  }
  return map;
}

export async function getSessionById(id: string): Promise<ProcessSessionRow | null> {
  const [row] = await db
    .select()
    .from(processSessions)
    .where(eq(processSessions.id, id))
    .limit(1);
  return row ?? null;
}

export async function getActiveSessions(): Promise<ProcessSessionRow[]> {
  return db
    .select()
    .from(processSessions)
    .where(inArray(processSessions.status, ['starting', 'running', 'stopping']))
    .orderBy(desc(processSessions.startedAt));
}

export async function listSessions(projectId: string, limit = 30): Promise<ProcessSessionRow[]> {
  return db
    .select()
    .from(processSessions)
    .where(eq(processSessions.projectId, projectId))
    .orderBy(desc(processSessions.startedAt))
    .limit(limit);
}

export async function countSessionsSince(projectId: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ value: sql<number>`count(*)` })
    .from(processSessions)
    .where(and(eq(processSessions.projectId, projectId), sql`${processSessions.startedAt} >= ${since}`));
  return Number(row?.value ?? 0);
}

/** Total recorded launches per project, used to restore restart counts on boot. */
export async function countSessionsByProject(): Promise<Map<string, number>> {
  const rows = await db
    .select({ projectId: processSessions.projectId, value: count() })
    .from(processSessions)
    .groupBy(processSessions.projectId);
  return new Map(rows.map((row) => [row.projectId, Number(row.value)]));
}

export async function expireStaleSessions(): Promise<void> {
  const active = await getActiveSessions();
  for (const session of active) {
    // ProcessManager performs the real liveness check; this is a safety net for
    // sessions belonging to projects that no longer exist or were never adopted.
    await db
      .update(processSessions)
      .set({
        status: 'lost',
        stoppedAt: new Date(),
      })
      .where(eq(processSessions.id, session.id));
  }
}
