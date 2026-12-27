import { randomUUID } from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import type { FirewallAuditEntryDto, FirewallSnapshotData } from '@server-manager/shared';
import { db } from '../../db/client.js';
import { firewallAuditLogs } from '../../db/schema.js';
import { NotFoundError } from '../../lib/errors.js';

export async function recordFirewallAudit(input: {
  actor: string;
  action: string;
  backend: string;
  summary: string;
  warnings?: string[];
  snapshotBefore?: FirewallSnapshotData | null;
}): Promise<string> {
  const id = randomUUID();
  await db.insert(firewallAuditLogs).values({
    id,
    actor: input.actor,
    action: input.action,
    backend: input.backend,
    summary: input.summary.slice(0, 512),
    warnings: JSON.stringify(input.warnings ?? []),
    snapshotBefore: input.snapshotBefore ? JSON.stringify(input.snapshotBefore) : null,
  });
  return id;
}

export async function listFirewallAuditLogs(limit = 40): Promise<FirewallAuditEntryDto[]> {
  const rows = await db
    .select({
      id: firewallAuditLogs.id,
      actor: firewallAuditLogs.actor,
      action: firewallAuditLogs.action,
      backend: firewallAuditLogs.backend,
      summary: firewallAuditLogs.summary,
      warnings: firewallAuditLogs.warnings,
      hasSnapshot: sql<number>`${firewallAuditLogs.snapshotBefore} IS NOT NULL`,
      restoredAt: firewallAuditLogs.restoredAt,
      createdAt: firewallAuditLogs.createdAt,
    })
    .from(firewallAuditLogs)
    .orderBy(desc(firewallAuditLogs.createdAt))
    .limit(limit);

  return rows.map((row) => {
    let warnings: string[] = [];
    try {
      const parsed = JSON.parse(row.warnings);
      if (Array.isArray(parsed)) warnings = parsed.map(String);
    } catch {
      warnings = [];
    }
    return {
      id: row.id,
      actor: row.actor,
      action: row.action,
      backend: row.backend,
      summary: row.summary,
      warnings,
      hasSnapshot: Boolean(row.hasSnapshot),
      restoredAt: row.restoredAt ? row.restoredAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  });
}

export async function getFirewallSnapshotById(id: string): Promise<FirewallSnapshotData> {
  const rows = await db
    .select()
    .from(firewallAuditLogs)
    .where(eq(firewallAuditLogs.id, id))
    .limit(1);

  const row = rows[0];
  if (!row || !row.snapshotBefore) {
    throw new NotFoundError('Firewall snapshot not found');
  }

  return JSON.parse(row.snapshotBefore) as FirewallSnapshotData;
}

export async function markFirewallAuditRestored(id: string): Promise<void> {
  await db
    .update(firewallAuditLogs)
    .set({ restoredAt: new Date() })
    .where(eq(firewallAuditLogs.id, id));
}
