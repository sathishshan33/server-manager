import { asc, eq, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { projects, type ProjectInsert, type ProjectRow } from '../../db/schema.js';

export async function listProjectRows(): Promise<ProjectRow[]> {
  return db
    .select()
    .from(projects)
    .orderBy(asc(projects.sortOrder), asc(projects.name));
}

export async function nextProjectSortOrder(): Promise<number> {
  const [row] = await db
    .select({ maxSortOrder: sql<number | null>`max(${projects.sortOrder})` })
    .from(projects);
  const max = Number(row?.maxSortOrder ?? -1);
  return Number.isFinite(max) ? max + 1 : 0;
}

export async function reorderProjectRows(ids: string[]): Promise<void> {
  await db.transaction(async (tx) => {
    for (const [index, id] of ids.entries()) {
      await tx
        .update(projects)
        .set({ sortOrder: index, updatedAt: new Date() })
        .where(eq(projects.id, id));
    }
  });
}

export async function findProjectRow(id: string): Promise<ProjectRow | null> {
  const [row] = await db.select().from(projects).where(eq(projects.id, id)).limit(1);
  return row ?? null;
}

export async function findProjectByName(name: string): Promise<ProjectRow | null> {
  const [row] = await db
    .select()
    .from(projects)
    .where(sql`lower(${projects.name}) = ${name.toLowerCase()}`)
    .limit(1);
  return row ?? null;
}

export async function findProjectBySlug(slug: string): Promise<ProjectRow | null> {
  const [row] = await db.select().from(projects).where(eq(projects.slug, slug)).limit(1);
  return row ?? null;
}

export async function findProjectByDirectory(directory: string): Promise<ProjectRow | null> {
  const [row] = await db
    .select()
    .from(projects)
    .where(eq(projects.installDirectory, directory))
    .limit(1);
  return row ?? null;
}

export async function insertProject(row: ProjectInsert): Promise<void> {
  await db.insert(projects).values(row);
}

export async function updateProjectRow(
  id: string,
  patch: Partial<ProjectInsert>,
): Promise<ProjectRow | null> {
  await db
    .update(projects)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(projects.id, id));
  return findProjectRow(id);
}

export async function deleteProjectRow(id: string): Promise<void> {
  await db.delete(projects).where(eq(projects.id, id));
}

export async function setDesiredState(
  id: string,
  desiredState: 'running' | 'stopped',
): Promise<void> {
  await db
    .update(projects)
    .set({ desiredState, updatedAt: new Date() })
    .where(eq(projects.id, id));
}

export async function saveDeploymentMetadata(
  id: string,
  metadata: {
    lastCommitHash: string | null;
    lastCommitMessage: string | null;
    lastDeployedAt: Date;
  },
): Promise<void> {
  await db
    .update(projects)
    .set({ ...metadata, updatedAt: new Date() })
    .where(eq(projects.id, id));
}
