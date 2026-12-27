import { asc, inArray, lt } from 'drizzle-orm';
import type { MaintenanceRunResult } from '@server-manager/shared';
import { db } from '../../db/client.js';
import { uptimeChecks, uptimeChecksArchive } from '../../db/schema.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { taskRegistry } from '../../lib/task-registry.js';
import { cleanupDatabaseBackups } from '../settings/database-backup.js';

export const UPTIME_RETENTION_DAYS = 365;
const ARCHIVE_BATCH_SIZE = 2_000;

/**
 * Move checks older than 365 days out of the hot table.
 * Each batch is one transaction: insert into the archive, then delete from hot.
 * Archived ids are preserved, and duplicate inserts are ignored so a crash between
 * commits cannot duplicate rows.
 */
export async function archiveOldUptimeChecks(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - UPTIME_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  let archived = 0;

  for (;;) {
    const moved = await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(uptimeChecks)
        .where(lt(uptimeChecks.checkedAt, cutoff))
        .orderBy(asc(uptimeChecks.checkedAt), asc(uptimeChecks.id))
        .limit(ARCHIVE_BATCH_SIZE);
      if (rows.length === 0) return 0;

      await tx
        .insert(uptimeChecksArchive)
        .ignore()
        .values(
          rows.map((row) => ({
            id: row.id,
            checkedAt: row.checkedAt,
            network: row.network,
            responseTimeMs: row.responseTimeMs,
            error: row.error,
            intervalSeconds: row.intervalSeconds,
          })),
        );
      await tx.delete(uptimeChecks).where(
        inArray(
          uptimeChecks.id,
          rows.map((row) => row.id),
        ),
      );
      return rows.length;
    });

    archived += moved;
    if (moved < ARCHIVE_BATCH_SIZE) break;
  }

  return archived;
}

export class UptimeArchiver {
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private running = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    this.scheduleMidnight();
    void this.run('startup');
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.started = false;
  }

  private async run(reason: string): Promise<void> {
    if (this.running) return;
    this.running = true;
    taskRegistry.setSystemTask('maintenanceRunning', true);
    try {
      await this.archiveChecks(reason);
      if (reason === 'midnight') await this.cleanupBackups(reason);
    } finally {
      this.running = false;
      taskRegistry.setSystemTask('maintenanceRunning', false);
    }
  }

  /** Run both maintenance tasks on demand from the UI. */
  async runNow(): Promise<MaintenanceRunResult> {
    if (this.running) {
      throw new AppError('Maintenance is already running', {
        statusCode: 409,
        code: 'maintenance_running',
      });
    }
    this.running = true;
    taskRegistry.setSystemTask('maintenanceRunning', true);
    try {
      const archived = await this.archiveChecks('manual');
      const deleted = await this.cleanupBackups('manual');
      return { archived, deleted };
    } finally {
      this.running = false;
      taskRegistry.setSystemTask('maintenanceRunning', false);
    }
  }

  private async archiveChecks(reason: string): Promise<number> {
    try {
      const archived = await archiveOldUptimeChecks();
      if (archived > 0) {
        logger.info({ archived, reason }, 'archived uptime checks older than 365 days');
      }
      return archived;
    } catch (error) {
      logger.error({ err: error, reason }, 'failed to archive old uptime checks');
      return 0;
    }
  }

  private async cleanupBackups(reason: string): Promise<number> {
    try {
      const deleted = await cleanupDatabaseBackups();
      if (deleted > 0) {
        logger.info({ deleted, reason }, 'deleted old database backup files');
      }
      return deleted;
    } catch (error) {
      logger.error({ err: error, reason }, 'failed to clean database backup files');
      return 0;
    }
  }

  private scheduleMidnight(): void {
    if (!this.started) return;
    const now = new Date();
    const next = new Date(now);
    next.setHours(24, 0, 5, 0);
    const delay = Math.max(1_000, next.getTime() - now.getTime());
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run('midnight').finally(() => this.scheduleMidnight());
    }, delay);
    this.timer.unref();
  }
}
