import { randomUUID } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import type { DatabaseDumpDto } from '@server-manager/shared';
import { config } from '../../config.js';
import { safeChildEnv } from '../../lib/child-env.js';
import { AppError, NotFoundError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { taskRegistry } from '../../lib/task-registry.js';

const DUMP_PREFIX = 'server-manager-backup-';
const BACKUP_DIR = path.join(config.repoRoot, '.tmp', 'backups');
const DUMP_TIMEOUT_MS = 10 * 60 * 1000;
const activeDownloads = new Set<string>();
let activeDumps = 0;

export interface DatabaseDumpFile {
  filePath: string;
  downloadName: string;
}

function timestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function dumpCommand(): string {
  return (
    process.env.SERVER_MANAGER_MYSQLDUMP_PATH ??
    (existsSync('/usr/bin/mysqldump')
      ? '/usr/bin/mysqldump'
      : existsSync('/usr/bin/mariadb-dump')
        ? '/usr/bin/mariadb-dump'
        : 'mariadb-dump')
  );
}

function databaseArguments(): { args: string[]; password: string } {
  let url: URL;
  try {
    url = new URL(config.databaseUrl);
  } catch {
    throw new AppError('Database configuration is invalid', {
      statusCode: 500,
      code: 'database_dump_config',
    });
  }
  if (url.protocol !== 'mysql:' && url.protocol !== 'mariadb:') {
    throw new AppError('Database configuration is invalid', {
      statusCode: 500,
      code: 'database_dump_config',
    });
  }
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  if (!database) {
    throw new AppError('Database name is not configured', {
      statusCode: 500,
      code: 'database_dump_config',
    });
  }

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = url.port || '3306';
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const args = [
    '--host',
    host,
    '--port',
    port,
    '--user',
    user,
    '--single-transaction',
    '--quick',
    '--triggers',
    '--default-character-set=utf8mb4',
    '--databases',
    database,
  ];
  if (config.databaseSsl) args.push('--ssl');
  return { args, password };
}

async function ensureBackupDirectory(): Promise<void> {
  await mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 });
}

async function removeBackup(filePath: string): Promise<void> {
  await mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 }).catch(() => undefined);
  await unlink(filePath).catch(() => undefined);
}

export function beginDatabaseDownload(filePath: string): void {
  activeDownloads.add(filePath);
}

export function endDatabaseDownload(filePath: string): void {
  activeDownloads.delete(filePath);
}

export async function createDatabaseDump(): Promise<DatabaseDumpDto> {
  if (activeDumps >= 1) {
    throw new AppError('A database backup is already being prepared', {
      statusCode: 409,
      code: 'database_dump_busy',
    });
  }
  activeDumps += 1;
  taskRegistry.setSystemTask('databaseDumpRunning', true);
  await ensureBackupDirectory();

  const id = randomUUID();
  const filePath = path.join(BACKUP_DIR, `${DUMP_PREFIX}${id}.sql`);
  const output = createWriteStream(filePath, { mode: 0o600 });
  let stderr = '';
  let child: ReturnType<typeof spawn> | null = null;
  let dumpTimer: NodeJS.Timeout | null = null;

  try {
    const { args, password } = databaseArguments();
    child = spawn(dumpCommand(), args, {
      env: safeChildEnv({ MYSQL_PWD: password }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (!child.stdout) throw new Error('mysqldump stdout stream is unavailable');
    const childStdout = child.stdout;

    dumpTimer = setTimeout(() => {
      if (child && !child.killed) child.kill('SIGKILL');
    }, DUMP_TIMEOUT_MS);
    dumpTimer.unref();

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 8_000) stderr += chunk.toString('utf8');
    });

    const exit = new Promise<number | null>((resolve, reject) => {
      child?.once('error', reject);
      child?.once('close', (code) => resolve(code));
    });
    const exitCode = await Promise.all([pipeline(childStdout, output), exit]).then(
      (result) => result[1],
    );
    if (exitCode !== 0) {
      throw new Error(`mysqldump exited with code ${exitCode ?? 'unknown'}`);
    }

    const info = await stat(filePath);
    if (info.size === 0) throw new Error('mysqldump produced an empty file');
    logger.info({ bytes: info.size, id }, 'database backup prepared');

    const downloadName = `server-manager-backup-${timestamp()}.sql`;
    return {
      id,
      fileName: downloadName,
      downloadUrl: `/api/settings/database-dump/${id}`,
    };
  } catch (error) {
    if (child && !child.killed) child.kill('SIGKILL');
    output.destroy();
    await removeBackup(filePath);
    logger.error({ err: error, stderr: stderr.slice(0, 2_000) }, 'database backup failed');
    throw new AppError('Database backup could not be created', {
      statusCode: 500,
      code: 'database_dump_failed',
    });
  } finally {
    if (dumpTimer) clearTimeout(dumpTimer);
    activeDumps = Math.max(0, activeDumps - 1);
    taskRegistry.setSystemTask('databaseDumpRunning', activeDumps > 0);
  }
}

export async function getDatabaseDump(id: string): Promise<DatabaseDumpFile> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new NotFoundError('Database backup not found');
  }
  const filePath = path.join(BACKUP_DIR, `${DUMP_PREFIX}${id}.sql`);
  let info;
  try {
    info = await stat(filePath);
  } catch {
    throw new NotFoundError('Database backup not found');
  }
  if (!info.isFile()) throw new NotFoundError('Database backup not found');
  return {
    filePath,
    downloadName: `server-manager-backup-${timestamp(info.mtime)}.sql`,
  };
}

export async function cleanupDatabaseBackups(): Promise<number> {
  let deleted = 0;
  const cleanDirectory = async (directory: string) => {
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!/^server-manager-backup-.*\.sql$/i.test(entry)) continue;
      const filePath = path.join(directory, entry);
      if (activeDownloads.has(filePath)) continue;
      try {
        await unlink(filePath);
        deleted += 1;
      } catch {
        // Ignore files that disappeared or could not be removed.
      }
    }
  };

  await cleanDirectory(BACKUP_DIR);
  await cleanDirectory(config.tmpDir);
  return deleted;
}
