import { asc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import {
  cloudflareTunnelRoutes,
  type CloudflareTunnelRouteRow,
} from '../../db/schema.js';
import { newId } from '../../lib/crypto.js';

export interface TunnelRouteInsertInput {
  id?: string;
  hostname: string;
  path: string | null;
  service: string;
  noTlsVerify: boolean;
  httpHostHeader: string | null;
  sortOrder?: number;
  syncedAt: Date | null;
}

export async function listTunnelRouteRows(): Promise<CloudflareTunnelRouteRow[]> {
  return db
    .select()
    .from(cloudflareTunnelRoutes)
    .orderBy(asc(cloudflareTunnelRoutes.sortOrder), asc(cloudflareTunnelRoutes.hostname));
}

export async function findTunnelRouteRow(id: string): Promise<CloudflareTunnelRouteRow | null> {
  const [row] = await db
    .select()
    .from(cloudflareTunnelRoutes)
    .where(eq(cloudflareTunnelRoutes.id, id))
    .limit(1);
  return row ?? null;
}

export async function nextTunnelRouteSortOrder(): Promise<number> {
  const [row] = await db
    .select({ maxSortOrder: sql<number | null>`max(${cloudflareTunnelRoutes.sortOrder})` })
    .from(cloudflareTunnelRoutes);
  const max = Number(row?.maxSortOrder ?? -1);
  return Number.isFinite(max) ? max + 1 : 0;
}

export async function insertTunnelRouteRow(
  input: TunnelRouteInsertInput,
): Promise<CloudflareTunnelRouteRow> {
  const now = new Date();
  const id = input.id ?? newId();
  const sortOrder = input.sortOrder ?? (await nextTunnelRouteSortOrder());
  await db.insert(cloudflareTunnelRoutes).values({
    id,
    hostname: input.hostname,
    path: input.path,
    service: input.service,
    noTlsVerify: input.noTlsVerify,
    httpHostHeader: input.httpHostHeader,
    sortOrder,
    syncedAt: input.syncedAt,
    createdAt: now,
    updatedAt: now,
  });
  const created = await findTunnelRouteRow(id);
  if (!created) throw new Error('Failed to read inserted tunnel route');
  return created;
}

export async function updateTunnelRouteRow(
  id: string,
  patch: Partial<
    Pick<
      CloudflareTunnelRouteRow,
      'hostname' | 'path' | 'service' | 'noTlsVerify' | 'httpHostHeader' | 'sortOrder' | 'syncedAt'
    >
  >,
): Promise<CloudflareTunnelRouteRow | null> {
  await db
    .update(cloudflareTunnelRoutes)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(cloudflareTunnelRoutes.id, id));
  return findTunnelRouteRow(id);
}

export async function deleteTunnelRouteRow(id: string): Promise<void> {
  await db.delete(cloudflareTunnelRoutes).where(eq(cloudflareTunnelRoutes.id, id));
}

export async function replaceAllTunnelRouteRows(
  entries: Array<{
    hostname: string;
    path: string | null;
    service: string;
    noTlsVerify: boolean;
    httpHostHeader: string | null;
  }>,
  syncedAt: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(cloudflareTunnelRoutes);
    if (entries.length > 0) {
      await tx.insert(cloudflareTunnelRoutes).values(
        entries.map((entry, index) => ({
          id: newId(),
          hostname: entry.hostname,
          path: entry.path,
          service: entry.service,
          noTlsVerify: entry.noTlsVerify,
          httpHostHeader: entry.httpHostHeader,
          sortOrder: index,
          syncedAt,
          createdAt: syncedAt,
          updatedAt: syncedAt,
        })),
      );
    }
  });
}
