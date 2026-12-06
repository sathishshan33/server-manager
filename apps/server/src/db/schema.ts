import { sql } from 'drizzle-orm';
import {
  bigint,
  datetime,
  float,
  index,
  int,
  longtext,
  mysqlEnum,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

export const projects = mysqlTable(
  'projects',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    name: varchar('name', { length: 120 }).notNull(),
    slug: varchar('slug', { length: 140 }).notNull(),
    repositoryUrl: varchar('repository_url', { length: 2048 }).notNull(),
    branch: varchar('branch', { length: 255 }).notNull().default('main'),
    installDirectory: varchar('install_directory', { length: 4096 }).notNull(),
    sourceType: mysqlEnum('source_type', ['git', 'local']).notNull().default('git'),
    /** Ordered JSON array of ProjectExecution entries. Exactly one is the runner. */
    executions: longtext('executions').notNull(),
    /** AES-256-GCM encrypted JSON. Never stored or returned as plaintext. */
    environmentVariables: longtext('environment_variables').notNull(),
    port: int('port'),
    desiredState: mysqlEnum('desired_state', ['running', 'stopped']).notNull().default('stopped'),
    restartPolicy: mysqlEnum('restart_policy', ['always', 'on-failure', 'never'])
      .notNull()
      .default('on-failure'),
    maxRestarts: int('max_restarts').notNull().default(5),
    restartDelayMs: int('restart_delay_ms').notNull().default(2000),
    stopTimeoutMs: int('stop_timeout_ms').notNull().default(10000),
    /** Manual position in the Projects view; ties fall back to name. */
    sortOrder: int('sort_order').notNull().default(0),
    lastCommitHash: varchar('last_commit_hash', { length: 64 }),
    lastCommitMessage: text('last_commit_message'),
    lastDeployedAt: datetime('last_deployed_at', { fsp: 3 }),
    createdAt: datetime('created_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    uniqueIndex('projects_name_unique').on(table.name),
    uniqueIndex('projects_slug_unique').on(table.slug),
    index('projects_desired_state_idx').on(table.desiredState),
    index('projects_sort_order_idx').on(table.sortOrder),
  ],
);

export const processSessions = mysqlTable(
  'process_sessions',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    projectId: varchar('project_id', { length: 36 })
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    pid: int('pid').notNull(),
    /** Linux /proc/<pid>/stat field 22 (clock ticks since boot), plus ISO fallback. */
    processStartTime: varchar('process_start_time', { length: 64 }).notNull(),
    command: text('command').notNull(),
    sessionUuid: varchar('session_uuid', { length: 64 }).notNull(),
    status: mysqlEnum('status', ['starting', 'running', 'stopping', 'stopped', 'crashed', 'lost'])
      .notNull()
      .default('starting'),
    startedAt: datetime('started_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    stoppedAt: datetime('stopped_at', { fsp: 3 }),
    exitCode: int('exit_code'),
    exitSignal: varchar('exit_signal', { length: 32 }),
  },
  (table) => [
    uniqueIndex('process_sessions_uuid_unique').on(table.sessionUuid),
    index('process_sessions_project_started_idx').on(table.projectId, table.startedAt),
    index('process_sessions_status_idx').on(table.status),
  ],
);

export const deployments = mysqlTable(
  'deployments',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    projectId: varchar('project_id', { length: 36 })
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    commitHash: varchar('commit_hash', { length: 64 }),
    commitMessage: text('commit_message'),
    branch: varchar('branch', { length: 255 }).notNull().default('main'),
    status: mysqlEnum('status', ['queued', 'running', 'success', 'failed', 'cancelled'])
      .notNull()
      .default('queued'),
    trigger: mysqlEnum('trigger', ['manual', 'auto', 'rollback']).notNull().default('manual'),
    error: text('error'),
    deploymentLogs: longtext('deployment_logs'),
    options: text('options'),
    startedAt: datetime('started_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    completedAt: datetime('completed_at', { fsp: 3 }),
  },
  (table) => [
    index('deployments_project_started_idx').on(table.projectId, table.startedAt),
    index('deployments_status_idx').on(table.status),
  ],
);

export const projectLogs = mysqlTable(
  'project_logs',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    projectId: varchar('project_id', { length: 36 })
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    sessionId: varchar('session_id', { length: 36 }).references(() => processSessions.id, {
      onDelete: 'set null',
      onUpdate: 'cascade',
    }),
    logType: mysqlEnum('log_type', ['stdout', 'stderr', 'system']).notNull(),
    message: text('message').notNull(),
    timestamp: datetime('timestamp', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    index('project_logs_project_timestamp_idx').on(table.projectId, table.timestamp),
    index('project_logs_session_idx').on(table.sessionId),
  ],
);

export const authSessions = mysqlTable(
  'auth_sessions',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    username: varchar('username', { length: 120 }).notNull(),
    expiresAt: datetime('expires_at', { fsp: 3 }).notNull(),
    createdAt: datetime('created_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    lastSeenAt: datetime('last_seen_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    uniqueIndex('auth_sessions_token_unique').on(table.tokenHash),
    index('auth_sessions_expires_idx').on(table.expiresAt),
  ],
);

export const settings = mysqlTable('settings', {
  key: varchar('key', { length: 100 }).primaryKey(),
  value: text('value').notNull(),
  updatedAt: datetime('updated_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
});

export const resourceSamples = mysqlTable(
  'resource_samples',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    projectId: varchar('project_id', { length: 36 })
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    cpuPercent: float('cpu_percent').notNull().default(0),
    memoryBytes: bigint('memory_bytes', { mode: 'number', unsigned: true }).notNull().default(0),
    processCount: int('process_count').notNull().default(0),
    sampledAt: datetime('sampled_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [index('resource_samples_project_time_idx').on(table.projectId, table.sampledAt)],
);

export const uptimeChecks = mysqlTable(
  'uptime_checks',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).autoincrement().primaryKey(),
    checkedAt: datetime('checked_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    network: mysqlEnum('network', ['ok', 'down', 'unknown']).notNull(),
    responseTimeMs: int('response_time_ms'),
    error: text('error'),
    /** Interval active when this cycle ran; keeps old history accurate if the interval changes. */
    intervalSeconds: int('interval_seconds').notNull(),
  },
  (table) => [index('uptime_checks_checked_at_idx').on(table.checkedAt)],
);

export const uptimeChecksArchive = mysqlTable(
  'uptime_checks_archive',
  {
    id: bigint('id', { mode: 'number', unsigned: true }).primaryKey(),
    checkedAt: datetime('checked_at', { fsp: 3 }).notNull(),
    network: mysqlEnum('network', ['ok', 'down', 'unknown']).notNull(),
    responseTimeMs: int('response_time_ms'),
    error: text('error'),
    intervalSeconds: int('interval_seconds').notNull(),
    archivedAt: datetime('archived_at', { fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [index('uptime_checks_archive_checked_at_idx').on(table.checkedAt)],
);

export type ProjectRow = typeof projects.$inferSelect;
export type ProjectInsert = typeof projects.$inferInsert;
export type ProcessSessionRow = typeof processSessions.$inferSelect;
export type DeploymentRow = typeof deployments.$inferSelect;
export type ProjectLogRow = typeof projectLogs.$inferSelect;
export type ResourceSampleRow = typeof resourceSamples.$inferSelect;
export type UptimeCheckRow = typeof uptimeChecks.$inferSelect;
export type UptimeArchivedCheckRow = typeof uptimeChecksArchive.$inferSelect;
