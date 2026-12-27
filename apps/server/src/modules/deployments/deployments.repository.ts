import { desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { deployments, projects, type DeploymentRow } from '../../db/schema.js';
import type { DeploymentStatus } from '@server-manager/shared';

export async function insertDeployment(row: {
  id: string;
  projectId: string;
  branch: string;
  trigger: 'manual' | 'auto' | 'rollback';
  options: Record<string, unknown>;
}): Promise<void> {
  await db.insert(deployments).values({
    ...row,
    status: 'queued',
    options: JSON.stringify(row.options),
    startedAt: new Date(),
  });
}

export async function markDeploymentRunning(id: string): Promise<void> {
  await db.update(deployments).set({ status: 'running' }).where(eq(deployments.id, id));
}

export async function finishDeployment(
  id: string,
  input: {
    status: Exclude<DeploymentStatus, 'queued' | 'running'>;
    deploymentLogs: string;
    error: string | null;
    commitHash: string | null;
    commitMessage: string | null;
    completedAt: Date;
  },
): Promise<void> {
  await db.update(deployments).set(input).where(eq(deployments.id, id));
}

export async function getDeployment(id: string): Promise<DeploymentRow | null> {
  const [row] = await db.select().from(deployments).where(eq(deployments.id, id)).limit(1);
  return row ?? null;
}

export async function listDeployments(projectId: string, limit = 50): Promise<DeploymentRow[]> {
  return db
    .select()
    .from(deployments)
    .where(eq(deployments.projectId, projectId))
    .orderBy(desc(deployments.startedAt))
    .limit(limit);
}

export async function listRecentDeployments(limit = 8): Promise<
  Array<DeploymentRow & { projectName: string | null }>
> {
  const rows = await db
    .select({
      deployment: deployments,
      projectName: projects.name,
    })
    .from(deployments)
    .leftJoin(projects, eq(deployments.projectId, projects.id))
    .orderBy(desc(deployments.startedAt))
    .limit(limit);
  return rows.map((row) => ({ ...row.deployment, projectName: row.projectName }));
}

export async function failStaleDeployments(): Promise<number> {
  const stale = await db
    .select({ id: deployments.id })
    .from(deployments)
    .where(inArray(deployments.status, ['queued', 'running']));
  if (stale.length === 0) return 0;
  const now = new Date();
  await db
    .update(deployments)
    .set({
      status: 'failed',
      error: 'Deployment interrupted by daemon restart',
      completedAt: now,
    })
    .where(
      inArray(
        deployments.id,
        stale.map((r) => r.id),
      ),
    );
  return stale.length;
}
