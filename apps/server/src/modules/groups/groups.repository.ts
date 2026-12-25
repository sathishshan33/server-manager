import { asc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import {
  projectGroupMembers,
  projectGroups,
  type ProjectGroupMemberRow,
  type ProjectGroupRow,
} from '../../db/schema.js';
import { newId } from '../../lib/crypto.js';

export interface GroupWithMembers {
  group: ProjectGroupRow;
  members: ProjectGroupMemberRow[];
}

export async function listGroupRows(): Promise<GroupWithMembers[]> {
  const [groups, members] = await Promise.all([
    db
      .select()
      .from(projectGroups)
      .orderBy(asc(projectGroups.sortOrder), asc(projectGroups.name)),
    db
      .select()
      .from(projectGroupMembers)
      .orderBy(asc(projectGroupMembers.sortOrder)),
  ]);

  const byGroup = new Map<string, ProjectGroupMemberRow[]>();
  for (const m of members) {
    const arr = byGroup.get(m.groupId) ?? [];
    arr.push(m);
    byGroup.set(m.groupId, arr);
  }

  return groups.map((group) => ({
    group,
    members: byGroup.get(group.id) ?? [],
  }));
}

export async function findGroupRow(id: string): Promise<GroupWithMembers | null> {
  const rows = await db
    .select()
    .from(projectGroups)
    .where(eq(projectGroups.id, id))
    .limit(1);
  const group = rows[0];
  if (!group) return null;

  const members = await db
    .select()
    .from(projectGroupMembers)
    .where(eq(projectGroupMembers.groupId, id))
    .orderBy(asc(projectGroupMembers.sortOrder));

  return { group, members };
}

export async function findGroupByName(name: string): Promise<ProjectGroupRow | null> {
  const rows = await db
    .select()
    .from(projectGroups)
    .where(eq(projectGroups.name, name))
    .limit(1);
  return rows[0] ?? null;
}

export async function nextGroupSortOrder(): Promise<number> {
  const [row] = await db
    .select({ maxSortOrder: sql<number | null>`max(${projectGroups.sortOrder})` })
    .from(projectGroups);
  const max = Number(row?.maxSortOrder ?? -1);
  return Number.isFinite(max) ? max + 1 : 0;
}

export async function reorderGroupRows(ids: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (const [index, id] of ids.entries()) {
      await tx
        .update(projectGroups)
        .set({ sortOrder: index, updatedAt: new Date() })
        .where(eq(projectGroups.id, id));
    }
  });
}

export async function insertGroupWithMembers(input: {
  id: string;
  name: string;
  description: string | null;
  projectIds: string[];
  sortOrder: number;
}): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.insert(projectGroups).values({
      id: input.id,
      name: input.name,
      description: input.description,
      sortOrder: input.sortOrder,
      createdAt: now,
      updatedAt: now,
    });
    if (input.projectIds.length > 0) {
      await tx.insert(projectGroupMembers).values(
        input.projectIds.map((projectId, index) => ({
          id: newId(),
          groupId: input.id,
          projectId,
          sortOrder: index,
        })),
      );
    }
  });
}

export async function updateGroupWithMembers(input: {
  id: string;
  name?: string;
  description?: string | null;
  projectIds?: string[];
}): Promise<void> {
  const now = new Date();
  await db.transaction(async (tx) => {
    const patch: Partial<ProjectGroupRow> = { updatedAt: now };
    if (input.name !== undefined) patch.name = input.name;
    if (input.description !== undefined) patch.description = input.description;
    await tx.update(projectGroups).set(patch).where(eq(projectGroups.id, input.id));

    if (input.projectIds !== undefined) {
      await tx.delete(projectGroupMembers).where(eq(projectGroupMembers.groupId, input.id));
      if (input.projectIds.length > 0) {
        await tx.insert(projectGroupMembers).values(
          input.projectIds.map((projectId, index) => ({
            id: newId(),
            groupId: input.id,
            projectId,
            sortOrder: index,
          })),
        );
      }
    }
  });
}

export async function reorderGroupMemberRows(groupId: string, projectIds: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(projectGroupMembers).where(eq(projectGroupMembers.groupId, groupId));
    if (projectIds.length > 0) {
      await tx.insert(projectGroupMembers).values(
        projectIds.map((projectId, index) => ({
          id: newId(),
          groupId,
          projectId,
          sortOrder: index,
        })),
      );
    }
    await tx
      .update(projectGroups)
      .set({ updatedAt: new Date() })
      .where(eq(projectGroups.id, groupId));
  });
}

export async function deleteGroupRow(id: string): Promise<void> {
  await db.delete(projectGroups).where(eq(projectGroups.id, id));
}
