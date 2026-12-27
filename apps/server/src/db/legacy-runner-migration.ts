import { and, eq, isNull } from 'drizzle-orm';
import { logger } from '../lib/logger.js';
import { extractLegacyRunners, parseRunners, serializeRunners } from '../modules/projects/runners.js';
import { serializeExecutions } from '../modules/projects/executions.js';
import { db } from './client.js';
import { processSessions, projects } from './schema.js';

/**
 * Idempotent startup backfill that moves any legacy `runner: true` entries
 * from `projects.executions` into `projects.runners` and links existing
 * `process_sessions` rows with `runner_id IS NULL`.
 *
 * Works identically on MySQL 8.0 and MariaDB 10.11 without relying on SQL
 * JSON_TABLE transformations.
 */
export async function migrateLegacyProjectRunners(): Promise<number> {
  const rows = await db.select().from(projects);
  let migratedCount = 0;

  for (const row of rows) {
    const existingRunners = parseRunners(row.runners);
    if (existingRunners.length > 0) continue;

    const extracted = extractLegacyRunners(row.executions, row.port ?? null);
    if (!extracted) continue;

    const firstRunnerId = extracted.runners[0]?.id ?? null;

    await db.transaction(async (tx) => {
      await tx
        .update(projects)
        .set({
          runners: serializeRunners(extracted.runners),
          executions: serializeExecutions(extracted.executions),
          updatedAt: new Date(),
        })
        .where(eq(projects.id, row.id));

      if (firstRunnerId) {
        await tx
          .update(processSessions)
          .set({ runnerId: firstRunnerId })
          .where(and(eq(processSessions.projectId, row.id), isNull(processSessions.runnerId)));
      }
    });

    migratedCount += 1;
    logger.info(
      { projectId: row.id, name: row.name, runners: extracted.runners.length },
      'migrated legacy project runner(s) into runners array',
    );
  }

  return migratedCount;
}
