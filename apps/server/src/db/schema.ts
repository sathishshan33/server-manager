import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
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
    /** Ordered JSON array of ProjectExecution entries (one-shot deploy commands). */
    executions: longtext('executions').notNull(),
    /** Ordered JSON array of ProjectRunner entries (long-lived processes). */
    runners: longtext('runners').notNull(),
    /** Optional JSON array of ProjectManualExecution entries run on demand. */
    manualExecutions: longtext('manual_executions').notNull(),
    /** Optional JSON array of ProjectDependency entries. */
    dependencies: longtext('dependencies').notNull(),
    /** JSON array of relative file paths marked to back up before deploy. */
    backupFiles: longtext('backup_files').notNull(),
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
    runnerId: varchar('runner_id', { length: 36 }),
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
    index('process_sessions_project_runner_idx').on(table.projectId, table.runnerId, table.startedAt),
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

export const firewallAuditLogs = mysqlTable(
  'firewall_audit_logs',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    actor: varchar('actor', { length: 120 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    backend: varchar('backend', { length: 32 }).notNull(),
    summary: varchar('summary', { length: 512 }).notNull(),
    warnings: longtext('warnings').notNull(),
    snapshotBefore: longtext('snapshot_before'),
    restoredAt: datetime('restored_at', { fsp: 3 }),
    createdAt: datetime('created_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [index('firewall_audit_created_at_idx').on(table.createdAt)],
);

export const projectGroups = mysqlTable(
  'project_groups',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    name: varchar('name', { length: 120 }).notNull(),
    description: text('description'),
    /** Manual position in the Groups view; ties fall back to name. */
    sortOrder: int('sort_order').notNull().default(0),
    createdAt: datetime('created_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    uniqueIndex('project_groups_name_unique').on(table.name),
    index('project_groups_sort_order_idx').on(table.sortOrder),
  ],
);

export const projectGroupMembers = mysqlTable(
  'project_group_members',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    groupId: varchar('group_id', { length: 36 })
      .notNull()
      .references(() => projectGroups.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    projectId: varchar('project_id', { length: 36 })
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    sortOrder: int('sort_order').notNull().default(0),
  },
  (table) => [
    uniqueIndex('project_group_members_group_project_unique').on(table.groupId, table.projectId),
    index('project_group_members_group_order_idx').on(table.groupId, table.sortOrder),
  ],
);

export const cloudflareTunnelRoutes = mysqlTable(
  'cloudflare_tunnel_routes',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    hostname: varchar('hostname', { length: 253 }).notNull(),
    path: varchar('path', { length: 256 }),
    service: varchar('service', { length: 512 }).notNull(),
    noTlsVerify: boolean('no_tls_verify').notNull().default(false),
    httpHostHeader: varchar('http_host_header', { length: 253 }),
    sortOrder: int('sort_order').notNull().default(0),
    syncedAt: datetime('synced_at', { fsp: 3 }),
    createdAt: datetime('created_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime('updated_at', { fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (table) => [
    index('cf_tunnel_routes_sort_order_idx').on(table.sortOrder),
    index('cf_tunnel_routes_hostname_idx').on(table.hostname),
  ],
);

export type ProjectRow = typeof projects.$inferSelect;
export type ProjectInsert = typeof projects.$inferInsert;
export type ProcessSessionRow = typeof processSessions.$inferSelect;
export type DeploymentRow = typeof deployments.$inferSelect;
export type ResourceSampleRow = typeof resourceSamples.$inferSelect;
export type UptimeCheckRow = typeof uptimeChecks.$inferSelect;
export type UptimeArchivedCheckRow = typeof uptimeChecksArchive.$inferSelect;
export type FirewallAuditLogRow = typeof firewallAuditLogs.$inferSelect;
export type ProjectGroupRow = typeof projectGroups.$inferSelect;
export type ProjectGroupMemberRow = typeof projectGroupMembers.$inferSelect;
export type CloudflareTunnelRouteRow = typeof cloudflareTunnelRoutes.$inferSelect;
