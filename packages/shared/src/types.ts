/**
 * Shared API contracts. These types are consumed by both the Fastify server and
 * the React client so that the wire format cannot silently drift.
 */

export const PROJECT_SOURCE_TYPES = ['git', 'local'] as const;
export type ProjectSourceType = (typeof PROJECT_SOURCE_TYPES)[number];

export const PROJECT_STATUSES = [
  'running',
  'stopped',
  'starting',
  'stopping',
  'crashed',
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const DESIRED_STATES = ['running', 'stopped'] as const;
export type DesiredState = (typeof DESIRED_STATES)[number];

export const RESTART_POLICIES = ['always', 'on-failure', 'never'] as const;
export type RestartPolicy = (typeof RESTART_POLICIES)[number];

export const DEPLOYMENT_STATUSES = [
  'queued',
  'running',
  'success',
  'failed',
  'cancelled',
] as const;
export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];

export const PROCESS_STATUSES = [
  'starting',
  'running',
  'stopping',
  'stopped',
  'crashed',
  'lost',
] as const;
export type ProcessStatus = (typeof PROCESS_STATUSES)[number];

export const LOG_TYPES = ['stdout', 'stderr', 'system'] as const;
export type LogType = (typeof LOG_TYPES)[number];

/**
 * One one-shot command in a project's deploy pipeline. Commands run
 * top-to-bottom during a deployment before runners are restarted.
 */
export interface ProjectExecution {
  id: string;
  label: string;
  command: string;
  /** Optional subdirectory of the project root where the command runs. */
  workingDirectory: string;
  /** @deprecated Legacy field kept only for reading pre-migration payloads. */
  runner?: boolean;
}

export interface ProjectExecutionInput {
  /** Reused when editing an existing execution; generated when omitted. */
  id?: string;
  label?: string;
  command: string;
  /** Optional path relative to the project root. */
  workingDirectory?: string;
  /** @deprecated Legacy field ignored on save. */
  runner?: boolean;
}

/**
 * One long-lived supervised process belonging to a project. A project can
 * define one or more runners; their array order controls both display order
 * in selection modals and sequential launch order.
 */
export interface ProjectRunner {
  id: string;
  label: string;
  command: string;
  /** Optional subdirectory of the project root where the runner starts. */
  workingDirectory: string;
  /** Optional per-runner port override. */
  port: number | null;
}

export interface ProjectRunnerInput {
  /** Reused when editing an existing runner; generated when omitted. */
  id?: string;
  label?: string;
  command: string;
  /** Optional path relative to the project root. */
  workingDirectory?: string;
  /** Optional per-runner port override. */
  port?: number | null;
}

export interface ProjectRunnerRuntime {
  runnerId: string;
  label: string;
  command: string;
  workingDirectory: string;
  port: number | null;
  status: ProjectStatus;
  pid: number | null;
  sessionId: string | null;
  startedAt: string | null;
  uptimeSeconds: number | null;
  cpuPercent: number;
  memoryBytes: number;
  processCount: number;
  restartCount: number;
  lastExitCode: number | null;
  lastExitSignal: string | null;
  autoRestartScheduled: boolean;
}

export interface ProjectRunnerActionItemResult {
  runnerId: string;
  label: string;
  status: 'ok' | 'error';
  error?: string;
}

export interface ProjectStartResult {
  project: ProjectDto;
  results: ProjectRunnerActionItemResult[];
}

/**
 * A manual command attached to a project. It is never executed automatically
 * during deploy; instead, the user can run it on demand from the UI.
 */
export interface ProjectManualExecution {
  id: string;
  label: string;
  command: string;
  /** Optional subdirectory of the project root where the command runs. */
  workingDirectory: string;
}

export interface ProjectManualExecutionInput {
  /** Reused when editing an existing manual execution; generated when omitted. */
  id?: string;
  label?: string;
  command: string;
  /** Optional path relative to the project root. */
  workingDirectory?: string;
}

export interface ManualExecutionRunResult {
  executionId: string;
  label: string;
  command: string;
  workingDirectory: string;
  status: 'success' | 'failed';
  exitCode: number | null;
  durationMs: number;
  output: string;
  logs?: Array<{
    type: LogType;
    message: string;
    timestamp: string;
  }>;
  error: string | null;
  startedAt: string;
  completedAt: string;
}

export interface ActiveDeploymentTask {
  deploymentId: string;
  projectId: string;
  projectName: string;
  branch: string;
  trigger: 'manual' | 'auto' | 'rollback';
  step: number;
  totalSteps: number;
  stepMessage: string;
  startedAt: string;
}

export type ProjectLifecycleTaskAction =
  | 'start'
  | 'stop'
  | 'restart'
  | 'deleteProcess'
  | 'deleteProject';

export interface ActiveProjectActionTask {
  projectId: string;
  action: ProjectLifecycleTaskAction;
  runnerIds?: string[];
  startedAt: string;
}

export interface ActiveManualExecutionTask {
  projectId: string;
  executionId: string;
  label: string;
  command: string;
  workingDirectory: string;
  startedAt: string;
  logs: Array<{
    type: LogType;
    message: string;
    timestamp: string;
  }>;
}

export interface ActiveGroupActionTask {
  groupId: string;
  groupName: string;
  action: 'start' | 'stop' | 'restart';
  completedCount: number;
  totalCount: number;
  currentProjectId: string | null;
  currentProjectName: string | null;
  startedAt: string;
}

export interface ActiveSystemTasks {
  databaseDumpRunning: boolean;
  maintenanceRunning: boolean;
  uptimeCheckRunning: boolean;
  tunnelSyncRunning: boolean;
}

export interface ActiveTasksSnapshot {
  deployments: ActiveDeploymentTask[];
  projectActions: ActiveProjectActionTask[];
  manualExecutions: ActiveManualExecutionTask[];
  recentManualResults: Record<string, Record<string, ManualExecutionRunResult>>;
  groupActions: ActiveGroupActionTask[];
  system: ActiveSystemTasks;
}

export const PROJECT_DEPENDENCY_KINDS = ['project', 'systemd'] as const;
export type ProjectDependencyKind = (typeof PROJECT_DEPENDENCY_KINDS)[number];

/**
 * Optional startup dependency for a project. When defined, Server-manager
 * starts projects in dependency order and waits for external services to
 * become active before starting the runner.
 */
export interface ProjectDependency {
  id: string;
  kind: ProjectDependencyKind;
  /**
   * For 'project': target project ID (UUID).
   * For 'systemd': unit name (e.g. 'mariadb.service', 'network-online.target').
   */
  target: string;
  /** Optional display label (e.g. target project name). */
  label?: string;
}

export interface ProjectDependencyInput {
  id?: string;
  kind: ProjectDependencyKind;
  target: string;
  label?: string;
}

export interface SystemdUnitSuggestion {
  unit: string;
  scope: 'system' | 'user';
  activeState: string;
  description: string;
}

export interface ProjectDto {
  id: string;
  name: string;
  slug: string;
  sourceType: ProjectSourceType;
  repositoryUrl: string;
  branch: string;
  installDirectory: string;
  /** Ordered deploy pipeline (one-shot commands). */
  executions: ProjectExecution[];
  /** Ordered supervised runners (long-lived processes). */
  runners: ProjectRunner[];
  /** On-demand commands that are run manually after deployment. */
  manualExecutions: ProjectManualExecution[];
  /** Optional startup dependencies (other projects, systemd units, or network). */
  dependencies: ProjectDependency[];
  /** Relative file paths marked in the Files tab to back up before deploy. */
  backupFiles: string[];
  /** Secret values are always returned masked by the API. */
  environmentVariables: Record<string, string>;
  port: number | null;
  desiredState: DesiredState;
  restartPolicy: RestartPolicy;
  maxRestarts: number;
  restartDelayMs: number;
  stopTimeoutMs: number;
  /** Manual position in the Projects view; lower values render first. */
  sortOrder: number;
  lastCommitHash: string | null;
  lastCommitMessage: string | null;
  lastDeployedAt: string | null;
  createdAt: string;
  updatedAt: string;
  runtime: ProjectRuntime;
}

export interface ProjectRuntime {
  status: ProjectStatus;
  pid: number | null;
  sessionId: string | null;
  startedAt: string | null;
  uptimeSeconds: number | null;
  cpuPercent: number;
  memoryBytes: number;
  /** Total size of the project directory on disk in bytes, or null if not yet measured. */
  diskBytes: number | null;
  processCount: number;
  restartCount: number;
  lastExitCode: number | null;
  lastExitSignal: string | null;
  autoRestartScheduled: boolean;
  /** Per-runner live runtime state in configured runner order. */
  runners: ProjectRunnerRuntime[];
}

export interface DiskUsage {
  device: string;
  label: string;
  model: string | null;
  mountpoint: string | null;
  filesystem: string | null;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  usagePercent: number;
  mounted: boolean;
  temperatureC: number | null;
}

export interface TemperatureReading {
  chip: string;
  label: string;
  celsius: number;
}

export interface CpuCoreUsage {
  index: number;
  usagePercent: number;
}

export interface CpuDetails {
  model: string;
  speedMhz: number;
  usagePercent: number;
  cores: CpuCoreUsage[];
  temperatures: TemperatureReading[];
}

export interface MemoryDetails {
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  freeBytes: number;
  cachedBytes: number;
  buffersBytes: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
  usagePercent: number;
  temperatures: TemperatureReading[];
}

export interface SystemHardware {
  hostname: string;
  os: string;
  kernel: string;
  arch: string;
  nodeVersion: string;
  systemVendor: string | null;
  systemModel: string | null;
  boardVendor: string | null;
  boardModel: string | null;
  biosVendor: string | null;
  biosVersion: string | null;
  biosDate: string | null;
}

export interface SystemDetails {
  sampledAt: string;
  localTime: string;
  timezone: string;
  uptimeSeconds: number;
  loadAverage: number[];
  cpu: CpuDetails;
  memory: MemoryDetails;
  disks: DiskUsage[];
  hardware: SystemHardware;
}

export interface SystemMetrics {
  cpuUsagePercent: number;
  cpuCores: number;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  memoryPercent: number;
  loadAverage: number[];
  uptimeSeconds: number;
  platform: string;
  arch: string;
  nodeVersion: string;
  disks: DiskUsage[];
}

export interface DaemonInfo {
  status: 'online';
  pid: number;
  version: string;
  startedAt: string;
  uptimeSeconds: number;
  shutdownMode: 'preserve' | 'stop';
  host: string;
  port: number;
  cpuPercent: number;
  memoryBytes: number;
}

export interface OverviewStats {
  totalProjects: number;
  runningProjects: number;
  stoppedProjects: number;
  crashedProjects: number;
  totalCpuPercent: number;
  totalMemoryBytes: number;
  memoryPercent: number;
  systemUptimeSeconds: number;
  daemonUptimeSeconds: number;
}

export interface FirewallServiceInfo {
  bridgeConnected: boolean;
  ufwInstalled: boolean;
  ufwActive: boolean;
  pid: number | null;
  memoryBytes: number | null;
}

export interface OverviewResponse {
  stats: OverviewStats;
  system: SystemMetrics;
  daemon: DaemonInfo;
  firewall: FirewallServiceInfo;
  projects: ProjectDto[];
  recentDeployments: DeploymentDto[];
}

export interface DeploymentDto {
  id: string;
  projectId: string;
  projectName?: string;
  commitHash: string | null;
  commitMessage: string | null;
  branch: string;
  status: DeploymentStatus;
  trigger: 'manual' | 'auto' | 'rollback';
  error: string | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  logs?: string;
}

export interface ProcessSessionDto {
  id: string;
  projectId: string;
  runnerId: string | null;
  pid: number;
  sessionUuid: string;
  command: string;
  status: ProcessStatus;
  startedAt: string;
  stoppedAt: string | null;
  exitCode: number | null;
  exitSignal: string | null;
  processStartTime: string;
}

export interface LogEntry {
  id?: number;
  projectId: string;
  sessionId: string | null;
  runnerId?: string | null;
  runnerLabel?: string | null;
  type: LogType;
  message: string;
  timestamp: string;
}

export interface LogsResponse {
  logs: LogEntry[];
  nextCursor: string | null;
}

export interface MetricSample {
  timestamp: string;
  cpuPercent: number;
  memoryBytes: number;
  processCount: number;
}

export interface ProjectMetricsResponse {
  current: ProjectRuntime;
  samples: MetricSample[];
}

export interface ProjectReadmeResponse {
  exists: boolean;
  fileName: string | null;
  content: string | null;
  /** True when the file exceeded the server's read limit. */
  truncated: boolean;
}

export interface GitStatus {
  isRepo: boolean;
  branch: string | null;
  commitHash: string | null;
  commitMessage: string | null;
  ahead: number;
  behind: number;
  dirty: boolean;
  files: string[];
  error?: string;
}

export interface GitBranch {
  name: string;
  current: boolean;
  remote: boolean;
}

export interface DeployRequest {
  /** Deploy a specific historical commit instead of the configured branch tip. */
  commitHash?: string;
  /** Overwrite local changes. Requires an explicit user choice in the UI. */
  force?: boolean;
  /** Back up the project .env before checkout and restore it afterward. */
  preserveEnv?: boolean;
  /** Optional subset of runner IDs to start after deploy; omitted starts all. */
  runnerIds?: string[];
}

export interface ProjectCreateInput {
  name: string;
  sourceType?: ProjectSourceType;
  /** Required when sourceType is "git". Ignored for local folders. */
  repositoryUrl?: string;
  /** Required when sourceType is "git". Ignored for local folders. */
  branch?: string;
  /** Required for local projects. Optional for Git projects: a folder is allocated under the projects root when omitted. */
  installDirectory?: string;
  /** Ordered one-shot deploy pipeline commands (may be empty). */
  executions: ProjectExecutionInput[];
  /** Ordered supervised runners (at least one required). */
  runners: ProjectRunnerInput[];
  /** Optional on-demand manual executions. */
  manualExecutions?: ProjectManualExecutionInput[];
  /** Optional startup dependencies. */
  dependencies?: ProjectDependencyInput[];
  environmentVariables?: Record<string, string>;
  port?: number | null;
  restartPolicy?: RestartPolicy;
  maxRestarts?: number;
  restartDelayMs?: number;
  stopTimeoutMs?: number;
}

export type ProjectUpdateInput = Partial<Omit<ProjectCreateInput, 'sourceType'>>;

export interface ProjectReorderInput {
  /** Complete ordered list of project ids. */
  ids: string[];
}

export interface DirectorySuggestion {
  name: string;
  path: string;
}

export interface ProjectEnvResponse {
  exists: boolean;
  content: string;
  modifiedAt: string | null;
}

export interface ProjectEnvUnlockResponse {
  token: string;
  expiresAt: string;
}

export interface ProjectFilesUnlockStatusResponse {
  configuredEmail: string | null;
  smtpConfigured: boolean;
  unlocked: boolean;
  unlockExpiresAt: string | null;
  challengePending: boolean;
  challengeExpiresAt: string | null;
  resendAvailableAt: string | null;
}

export interface ProjectFilesUnlockSendResponse {
  maskedEmail: string;
  expiresAt: string;
  resendAvailableAt: string;
}

export interface ProjectFilesUnlockVerifyResponse {
  token: string;
  expiresAt: string;
}

export interface ProjectFileEntry {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size: number;
  modifiedAt: string | null;
  isSymlink: boolean;
  backupBeforeDeploy: boolean;
}

export interface ProjectFileListResponse {
  directory: string;
  entries: ProjectFileEntry[];
}

export interface ProjectFileResponse {
  path: string;
  name: string;
  exists: boolean;
  content: string;
  size: number;
  modifiedAt: string | null;
}

export interface DatabaseDumpDto {
  id: string;
  fileName: string;
  downloadUrl: string;
}

export interface ManagerSettings {
  logRetentionDays: number;
  logMaxFileBytes: number;
  logMaxFiles: number;
  metricsRetentionHours: number;
  autoRestartEnabled: boolean;
  defaultStopTimeoutMs: number;
}

export interface MaintenanceRunResult {
  /** Uptime rows moved from the hot table into the archive. */
  archived: number;
  /** Database backup files removed from disk. */
  deleted: number;
}

export type UptimeNetworkState = 'ok' | 'down' | 'unknown';

export interface UptimeCheckDto {
  id: number;
  checkedAt: string;
  network: UptimeNetworkState;
  responseTimeMs: number | null;
  error: string | null;
  intervalSeconds: number;
}

export interface UptimeSettingsDto {
  enabled: boolean;
  intervalSeconds: number;
  endpoint: string;
  timeoutMs: number;
}

export interface UptimeCurrentStatus {
  server: 'up' | 'unknown';
  network: UptimeNetworkState;
  schedulerActive: boolean;
  lastCheckAt: string | null;
  lastCheck: UptimeCheckDto | null;
  lastSuccessAt: string | null;
  nextCheckAt: string | null;
  totalChecks: number;
}

export interface UptimeStatusResponse {
  settings: UptimeSettingsDto;
  current: UptimeCurrentStatus;
}

export interface UptimeGapDto {
  start: string;
  end: string;
  durationMs: number;
  missingChecks: number;
}

export interface UptimeIncidentDto {
  start: string;
  end: string;
  durationMs: number;
  checks: number;
  error: string | null;
}

export interface UptimeIntervalSegmentDto {
  intervalSeconds: number;
  from: string;
  to: string;
  checks: number;
}

export interface UptimeStatsDto {
  period: {
    from: string;
    to: string;
  };
  counts: {
    recordedChecks: number;
    missingChecks: number;
    networkOk: number;
    networkDown: number;
    networkUnknown: number;
    networkFailures: number;
  };
  uptime: {
    serverUptimePercent: number | null;
    serverUpMs: number;
    serverUnknownMs: number;
    networkUptimePercent: number | null;
    networkDowntimePercent: number | null;
    longestContinuousServerMs: number;
  };
  network: {
    averageResponseTimeMs: number | null;
    minResponseTimeMs: number | null;
    maxResponseTimeMs: number | null;
    p95ResponseTimeMs: number | null;
    longestOutageMs: number;
    longestOutageChecks: number;
  };
  gaps: UptimeGapDto[];
  incidents: UptimeIncidentDto[];
  intervalSegments: UptimeIntervalSegmentDto[];
}

export interface UptimeTimelinePoint {
  timestamp: string;
  serverUptimePercent: number | null;
  networkUptimePercent: number | null;
  latencyMs: number | null;
  recordedChecks: number;
  missingChecks: number;
}

export interface UptimeTimelineResponse {
  from: string;
  to: string;
  bucketSeconds: number;
  points: UptimeTimelinePoint[];
}

export interface UptimeHistoryResponse {
  checks: UptimeCheckDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export type WsClientMessage =
  | { type: 'subscribe_logs'; projectId: string }
  | { type: 'unsubscribe_logs'; projectId: string }
  | { type: 'ping' };

export type WsServerMessage =
  | { type: 'hello'; data: DaemonInfo }
  | { type: 'overview'; data: OverviewResponse }
  | { type: 'project'; data: ProjectDto }
  | { type: 'project_removed'; data: { projectId: string } }
  | { type: 'log'; data: LogEntry }
  | { type: 'deployment'; data: DeploymentDto }
  | {
      type: 'deployment_log';
      data: {
        projectId: string;
        deploymentId: string;
        stream: 'stdout' | 'stderr' | 'system';
        message: string;
        timestamp: string;
      };
    }
  | { type: 'notification'; data: { level: 'info' | 'warn' | 'error'; message: string } }
  | { type: 'tasks'; data: ActiveTasksSnapshot }
  | { type: 'pong' };

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export const UFW_POLICIES = ['allow', 'deny', 'reject'] as const;
export type UfwPolicy = (typeof UFW_POLICIES)[number];

export const UFW_RULE_ACTIONS = ['allow', 'deny', 'reject', 'limit'] as const;
export type UfwRuleAction = (typeof UFW_RULE_ACTIONS)[number];

export const UFW_DIRECTIONS = ['in', 'out', 'route'] as const;
export type UfwDirection = (typeof UFW_DIRECTIONS)[number];

export const UFW_PROTOCOLS = ['any', 'tcp', 'udp'] as const;
export type UfwProtocol = (typeof UFW_PROTOCOLS)[number];

export const UFW_LOGGING_LEVELS = ['off', 'low', 'medium', 'high', 'full'] as const;
export type UfwLoggingLevel = (typeof UFW_LOGGING_LEVELS)[number];

export interface UfwRule {
  number: number;
  to: string;
  action: string;
  direction: UfwDirection;
  from: string;
  ipv6: boolean;
  interfaceIn: string | null;
  interfaceOut: string | null;
  comment: string | null;
  raw: string;
}

export interface UfwStatusData {
  installed: boolean;
  active: boolean;
  defaultIncoming: UfwPolicy | null;
  defaultOutgoing: UfwPolicy | null;
  defaultRouted: UfwPolicy | null;
  logging: UfwLoggingLevel | null;
  rules: UfwRule[];
  appProfiles: string[];
  rawStatus: string;
}

export interface UfwStatusResponse extends UfwStatusData {
  bridgeConnected: boolean;
  bridgeError: string | null;
}

export interface UfwRuleInput {
  action: UfwRuleAction;
  direction: UfwDirection;
  protocol: UfwProtocol;
  port?: string;
  from?: string;
  to?: string;
  interfaceName?: string;
  appProfile?: string;
  comment?: string;
  insertAt?: number;
}

export interface UfwDefaultsInput {
  incoming?: UfwPolicy;
  outgoing?: UfwPolicy;
  routed?: UfwPolicy;
  logging?: UfwLoggingLevel;
}

export type UfwBridgeAction =
  | { action: 'status' }
  | { action: 'service_status' }
  | { action: 'discover' }
  | { action: 'enable' }
  | { action: 'reload' }
  | { action: 'set_defaults'; payload: UfwDefaultsInput }
  | { action: 'add_rule'; payload: UfwRuleInput }
  | { action: 'delete_rule'; payload: { number: number } }
  | { action: 'iptables_add_rule'; payload: IptablesRuleInput }
  | { action: 'iptables_replace_rule'; payload: IptablesReplaceInput }
  | { action: 'iptables_delete_rule'; payload: IptablesDeleteInput }
  | { action: 'iptables_move_rule'; payload: IptablesMoveInput }
  | { action: 'iptables_set_policy'; payload: IptablesPolicyInput }
  | { action: 'nft_add_rule'; payload: NftRuleInput }
  | { action: 'nft_delete_rule'; payload: NftDeleteInput }
  | { action: 'restore_snapshot'; payload: FirewallSnapshotData };

export type UfwBridgeRequest = { id: string } & UfwBridgeAction;

export interface UfwBridgeServiceData {
  pid: number;
  memoryBytes: number | null;
  ufwInstalled: boolean;
  ufwActive: boolean;
}

export type UfwBridgeResponse =
  | {
      id: string;
      ok: true;
      data: UfwStatusData | UfwBridgeServiceData | FirewallDiscoveryData | FirewallMutationResult;
    }
  | { id: string; ok: false; error: { code: string; message: string; statusCode?: number } };

export interface FirewallTwoFactorStatusResponse {
  configuredEmail: string | null;
  smtpConfigured: boolean;
  unlocked: boolean;
  unlockExpiresAt: string | null;
  challengePending: boolean;
  challengeExpiresAt: string | null;
  resendAvailableAt: string | null;
}

export interface FirewallTwoFactorSendResponse {
  maskedEmail: string;
  expiresAt: string;
  resendAvailableAt: string;
}

export interface FirewallTwoFactorVerifyResponse {
  token: string;
  expiresAt: string;
}

export interface CloudflareTunnelConnection {
  id: string;
  clientId: string;
  clientVersion: string;
  originIp: string;
  openedAt: string;
  coloName: string;
}

export interface CloudflareIngressRule {
  id: string;
  index: number;
  hostname: string;
  path: string | null;
  service: string;
  noTlsVerify: boolean;
  httpHostHeader: string | null;
  sortOrder: number;
  syncedAt: string | null;
}

export interface CloudflareTunnelStatusResponse {
  configured: boolean;
  configError: string | null;
  tunnelId: string | null;
  tunnelName: string | null;
  status: 'healthy' | 'degraded' | 'inactive' | 'down' | null;
  connections: CloudflareTunnelConnection[];
  rules: CloudflareIngressRule[];
  catchAllService: string;
  lastSyncedAt: string | null;
}

export interface CloudflareIngressInput {
  hostname: string;
  path?: string;
  service: string;
  noTlsVerify?: boolean;
  httpHostHeader?: string;
  syncDns?: boolean;
}

export const FIREWALL_RULE_ORIGINS = [
  'ufw',
  'docker',
  'server-manager',
  'system',
  'unknown',
] as const;
export type FirewallRuleOrigin = (typeof FIREWALL_RULE_ORIGINS)[number];

export const FIREWALL_BACKENDS = ['ufw', 'iptables', 'ip6tables', 'nftables'] as const;
export type FirewallBackend = (typeof FIREWALL_BACKENDS)[number];

export const IPTABLES_TABLES = ['filter', 'nat', 'mangle', 'raw', 'security'] as const;
export type IptablesTable = (typeof IPTABLES_TABLES)[number];

export const IPTABLES_ACTIONS = ['ACCEPT', 'DROP', 'REJECT', 'RETURN', 'LOG'] as const;
export type IptablesAction = (typeof IPTABLES_ACTIONS)[number];

export const IPTABLES_PROTOCOLS = ['all', 'tcp', 'udp', 'icmp', 'icmpv6'] as const;
export type IptablesProtocol = (typeof IPTABLES_PROTOCOLS)[number];

export interface FirewallInterfaceInfo {
  name: string;
  state: string;
  addresses: string[];
  kind: string | null;
}

export interface FirewallBackendCapabilities {
  ufwInstalled: boolean;
  ufwActive: boolean;
  iptablesInstalled: boolean;
  iptablesMode: 'nf_tables' | 'legacy' | 'unknown' | null;
  ip6tablesInstalled: boolean;
  nftablesInstalled: boolean;
  nftablesActive: boolean;
  dockerDetected: boolean;
  tablesAvailable: string[];
  interfaces: FirewallInterfaceInfo[];
  persistenceNotes: string[];
}

export interface FirewallChainInfo {
  backend: 'iptables' | 'ip6tables' | 'nftables';
  family: string;
  table: string;
  name: string;
  policy: string | null;
  hook: string | null;
  priority: number | null;
  packets: number | null;
  bytes: number | null;
  references: number | null;
  origin: FirewallRuleOrigin;
  isDockerManaged: boolean;
  isDockerUser: boolean;
  ruleCount: number;
}

export interface FirewallRuleExplanation {
  summary: string;
  verifiedFacts: string[];
  inferredImpacts: string[];
  affectedTraffic: string;
  affectedNetworks: string;
  affectedPorts: string;
  dockerImpact: string | null;
  sshImpact: string | null;
  precedenceNote: string | null;
}

export interface UnifiedFirewallRule {
  id: string;
  backend: FirewallBackend;
  family: 'ipv4' | 'ipv6' | 'inet' | 'other';
  table: string;
  chain: string;
  position: number;
  handle: number | null;
  action: string;
  protocol: string;
  source: string;
  destination: string;
  sourcePort: string | null;
  destinationPort: string | null;
  inInterface: string | null;
  outInterface: string | null;
  ctstate: string | null;
  packets: number | null;
  bytes: number | null;
  comment: string | null;
  active: boolean;
  persistent: boolean | null;
  origin: FirewallRuleOrigin;
  originLabel: string;
  mirroredFrom: string | null;
  raw: string;
  extra: string;
  explanation: FirewallRuleExplanation;
}

export interface NetworkFlowStageRule {
  id: string;
  action: string;
  summary: string;
  origin: FirewallRuleOrigin;
  packets: number | null;
}

export interface NetworkFlowNode {
  id: string;
  title: string;
  subtitle: string;
  kind: 'source' | 'interface' | 'chain' | 'decision' | 'target';
  tone: 'neutral' | 'allow' | 'warn' | 'block';
  policy?: string | null;
  ruleCount?: number;
  highlights: NetworkFlowStageRule[];
}

export interface NetworkFlowEdge {
  from: string;
  to: string;
  label?: string;
}

export interface NetworkFlowModel {
  nodes: NetworkFlowNode[];
  edges: NetworkFlowEdge[];
  dockerPublishedPorts: Array<{
    protocol: string;
    hostPort: string;
    containerIp: string;
    containerPort: string;
  }>;
  blockingAlerts: string[];
}

export interface FirewallDockerSummary {
  detected: boolean;
  dockerUserRules: number;
  dockerUserBlockingRules: number;
  dockerManagedChains: string[];
  warnings: string[];
}

export interface FirewallDiscoveryData {
  discoveredAt: string;
  capabilities: FirewallBackendCapabilities;
  ufw: UfwStatusData;
  chains: FirewallChainInfo[];
  rules: UnifiedFirewallRule[];
  networkFlow: NetworkFlowModel;
  dockerSummary: FirewallDockerSummary;
}

export interface FirewallDiscoveryResponse extends FirewallDiscoveryData {
  bridgeConnected: boolean;
  bridgeError: string | null;
}

export interface FirewallSnapshotData {
  capturedAt: string;
  iptablesSave: string | null;
  ip6tablesSave: string | null;
}

export interface FirewallMutationResult {
  discovery: FirewallDiscoveryData;
  snapshotBefore: FirewallSnapshotData;
}

export interface IptablesRuleInput {
  family: 'ipv4' | 'ipv6';
  table: IptablesTable;
  chain: string;
  position?: number;
  action: IptablesAction;
  protocol: IptablesProtocol;
  source?: string;
  destination?: string;
  sourcePort?: string;
  destinationPort?: string;
  inInterface?: string;
  outInterface?: string;
  ctstate?: string;
  comment?: string;
}

export interface IptablesReplaceInput extends IptablesRuleInput {
  position: number;
}

export interface IptablesDeleteInput {
  family: 'ipv4' | 'ipv6';
  table: IptablesTable;
  chain: string;
  position: number;
}

export interface IptablesMoveInput {
  family: 'ipv4' | 'ipv6';
  table: IptablesTable;
  chain: string;
  fromPosition: number;
  toPosition: number;
}

export interface IptablesPolicyInput {
  family: 'ipv4' | 'ipv6';
  table: IptablesTable;
  chain: 'INPUT' | 'FORWARD' | 'OUTPUT' | 'PREROUTING' | 'POSTROUTING';
  policy: 'ACCEPT' | 'DROP';
}

export interface NftRuleInput {
  family: 'ip' | 'ip6' | 'inet';
  table: string;
  chain: string;
  action: 'accept' | 'drop' | 'reject' | 'return';
  protocol?: 'tcp' | 'udp' | 'icmp' | 'icmpv6';
  source?: string;
  destination?: string;
  destinationPort?: string;
  inInterface?: string;
  outInterface?: string;
  ctstate?: string;
  comment?: string;
}

export interface NftDeleteInput {
  family: 'ip' | 'ip6' | 'inet';
  table: string;
  chain: string;
  handle: number;
}

export interface FirewallAuditEntryDto {
  id: string;
  actor: string;
  action: string;
  backend: string;
  summary: string;
  warnings: string[];
  hasSnapshot: boolean;
  restoredAt: string | null;
  createdAt: string;
}

export interface ProjectGroupDto {
  id: string;
  name: string;
  description: string | null;
  projectIds: string[];
  /** Manual position in the Groups view; lower values render first. */
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectGroupListReorderInput {
  /** Complete ordered list of group ids. */
  ids: string[];
}

export interface ProjectGroupInput {
  name: string;
  description?: string | null;
  projectIds: string[];
}

export interface ProjectGroupStartInput {
  /** Optional map of projectId -> selected runnerIds. Omitted projects run all runners. */
  runnerSelections?: Record<string, string[]>;
}

export interface ProjectGroupActionItemResult {
  projectId: string;
  projectName: string;
  status: 'ok' | 'error';
  error?: string;
}

export interface ProjectGroupActionResult {
  groupId: string;
  groupName: string;
  action: 'start' | 'stop' | 'restart';
  results: ProjectGroupActionItemResult[];
}
