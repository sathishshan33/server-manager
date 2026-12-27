import type {
  ActiveTasksSnapshot,
  DeploymentDto,
  DeployRequest,
  DirectorySuggestion,
  GitBranch,
  GitStatus,
  LogsResponse,
  MaintenanceRunResult,
  ManagerSettings,
  ManualExecutionRunResult,
  OverviewResponse,
  ProjectCreateInput,
  ProjectDto,
  ProjectMetricsResponse,
  ProjectEnvResponse,
  ProjectEnvUnlockResponse,
  ProjectFileListResponse,
  ProjectFileResponse,
  ProjectFilesUnlockSendResponse,
  ProjectFilesUnlockStatusResponse,
  ProjectFilesUnlockVerifyResponse,
  ProjectReadmeResponse,
  ProjectReorderInput,
  ProjectStartResult,
  ProjectUpdateInput,
  ProcessSessionDto,
  DaemonInfo,
  UptimeCheckDto,
  UptimeHistoryResponse,
  UptimeSettingsDto,
  UptimeStatsDto,
  UptimeStatusResponse,
  UptimeTimelineResponse,
  SystemDetails,
  SystemdUnitSuggestion,
  DatabaseDumpDto,
  UfwDefaultsInput,
  UfwRuleInput,
  UfwStatusResponse,
  FirewallTwoFactorSendResponse,
  FirewallTwoFactorStatusResponse,
  FirewallTwoFactorVerifyResponse,
  CloudflareIngressInput,
  CloudflareTunnelStatusResponse,
  FirewallAuditEntryDto,
  FirewallDiscoveryResponse,
  IptablesDeleteInput,
  IptablesMoveInput,
  IptablesPolicyInput,
  IptablesReplaceInput,
  IptablesRuleInput,
  NftDeleteInput,
  NftRuleInput,
  ProjectGroupActionResult,
  ProjectGroupDto,
  ProjectGroupInput,
} from '@server-manager/shared';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    message: string,
    options: { status?: number; code?: string; details?: unknown } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = options.status ?? 500;
    this.code = options.code ?? 'internal_error';
    this.details = options.details;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  });

  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');
  const body = isJson ? await response.json().catch(() => null) : await response.text();

  if (!response.ok) {
    const error =
      body && typeof body === 'object' && 'error' in body
        ? (body as { error: { message?: string; code?: string; details?: unknown } }).error
        : null;
    throw new ApiError(error?.message || `Request failed (${response.status})`, {
      status: response.status,
      code: error?.code,
      details: error?.details,
    });
  }
  return body as T;
}

function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}

const FIREWALL_TOKEN_STORAGE_KEY = 'sm:firewall-token';
const PROJECT_FILES_TOKEN_PREFIX = 'sm:project-files-token:';

function readSessionToken(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSessionToken(key: string, token: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (token) window.sessionStorage.setItem(key, token);
    else window.sessionStorage.removeItem(key);
  } catch {
    // Ignore storage quota/privacy errors
  }
}

let firewallToken: string | null = readSessionToken(FIREWALL_TOKEN_STORAGE_KEY);

export function getFirewallToken(): string | null {
  if (!firewallToken) {
    firewallToken = readSessionToken(FIREWALL_TOKEN_STORAGE_KEY);
  }
  return firewallToken;
}

export function setFirewallToken(token: string | null): void {
  firewallToken = token;
  writeSessionToken(FIREWALL_TOKEN_STORAGE_KEY, token);
}

export function getProjectFilesToken(projectId: string): string | null {
  return readSessionToken(`${PROJECT_FILES_TOKEN_PREFIX}${projectId}`);
}

export function setProjectFilesToken(projectId: string, token: string | null): void {
  writeSessionToken(`${PROJECT_FILES_TOKEN_PREFIX}${projectId}`, token);
}

function firewallHeaders(): Record<string, string> {
  const token = getFirewallToken();
  return token ? { 'x-firewall-token': token } : {};
}

export const api = {
  auth: {
    me: () => request<{ user: { username: string } }>('/api/auth/me'),
    login: (username: string, password: string) =>
      request<{ user: { username: string } }>('/api/auth/login', {
        method: 'POST',
        body: jsonBody({ username, password }),
      }),
    logout: () =>
      request<{ ok: boolean }>('/api/auth/logout', {
        method: 'POST',
        body: jsonBody({}),
      }),
  },
  overview: () => request<OverviewResponse>('/api/overview'),
  daemon: () => request<DaemonInfo>('/api/daemon'),
  tasks: () => request<ActiveTasksSnapshot>('/api/tasks'),
  projects: {
    list: () => request<ProjectDto[]>('/api/projects'),
    systemdUnits: () =>
      request<{ units: SystemdUnitSuggestion[] }>('/api/projects/dependencies/systemd-units'),
    reorder: (input: ProjectReorderInput) =>
      request<ProjectDto[]>('/api/projects/order', {
        method: 'PUT',
        body: jsonBody(input),
      }),
    directories: (input: string, scope: 'git' | 'local') => {
      const query = new URLSearchParams({ input, scope });
      return request<{ directories: DirectorySuggestion[] }>(
        `/api/projects/directories?${query.toString()}`,
      );
    },
    subdirectories: (base: string, input: string, scope: 'git' | 'local') => {
      const query = new URLSearchParams({ base, input, scope });
      return request<{ directories: DirectorySuggestion[] }>(
        `/api/projects/subdirectories?${query.toString()}`,
      );
    },
    get: (id: string) => request<ProjectDto>(`/api/projects/${id}`),
    create: (input: ProjectCreateInput) =>
      request<ProjectDto>('/api/projects', { method: 'POST', body: jsonBody(input) }),
    update: (id: string, input: ProjectUpdateInput) =>
      request<ProjectDto>(`/api/projects/${id}`, { method: 'PATCH', body: jsonBody(input) }),
    remove: (id: string, deleteDirectory: boolean, confirmName?: string) =>
      request<{ ok: boolean }>(`/api/projects/${id}`, {
        method: 'DELETE',
        body: jsonBody({ deleteDirectory, confirmName }),
      }),
    start: (id: string, runnerIds?: string[]) =>
      request<ProjectStartResult>(`/api/projects/${id}/start`, {
        method: 'POST',
        body: jsonBody(runnerIds && runnerIds.length > 0 ? { runnerIds } : {}),
      }),
    stop: (id: string, runnerIds?: string[]) =>
      request<ProjectDto>(`/api/projects/${id}/stop`, {
        method: 'POST',
        body: jsonBody(runnerIds && runnerIds.length > 0 ? { runnerIds } : {}),
      }),
    restart: (id: string, runnerIds?: string[]) =>
      request<ProjectStartResult>(`/api/projects/${id}/restart`, {
        method: 'POST',
        body: jsonBody(runnerIds && runnerIds.length > 0 ? { runnerIds } : {}),
      }),
    deleteProcess: (id: string, runnerIds?: string[]) =>
      request<ProjectDto>(`/api/projects/${id}/process`, {
        method: 'DELETE',
        body: jsonBody(runnerIds && runnerIds.length > 0 ? { runnerIds } : {}),
      }),
    deploy: (id: string, input: DeployRequest) =>
      request<DeploymentDto>(`/api/projects/${id}/deploy`, {
        method: 'POST',
        body: jsonBody(input),
      }),
    runManualExecution: (id: string, executionId: string) =>
      request<ManualExecutionRunResult>(
        `/api/projects/${id}/manual-executions/${executionId}/run`,
        {
          method: 'POST',
          body: jsonBody({}),
        },
      ),
    deployments: (id: string) =>
      request<DeploymentDto[]>(`/api/projects/${id}/deployments`),
    readme: (id: string) => request<ProjectReadmeResponse>(`/api/projects/${id}/readme`),
    env: {
      unlock: (id: string, password: string) =>
        request<ProjectEnvUnlockResponse>(`/api/projects/${id}/env/unlock`, {
          method: 'POST',
          body: jsonBody({ password }),
        }),
      lock: (id: string, token: string) =>
        request<{ ok: boolean }>(`/api/projects/${id}/env/lock`, {
          method: 'POST',
          body: jsonBody({}),
          headers: { 'x-project-env-token': token },
        }),
      read: (id: string, token: string) =>
        request<ProjectEnvResponse>(`/api/projects/${id}/env`, {
          headers: { 'x-project-env-token': token },
        }),
      write: (id: string, token: string, content: string) =>
        request<ProjectEnvResponse>(`/api/projects/${id}/env`, {
          method: 'PUT',
          body: jsonBody({ content }),
          headers: { 'x-project-env-token': token },
        }),
    },
    files: {
      status: (id: string, token?: string | null) =>
        request<ProjectFilesUnlockStatusResponse>(`/api/projects/${id}/files/unlock/status`, {
          headers: token ? { 'x-project-files-token': token } : {},
        }),
      sendCode: (id: string, password: string) =>
        request<ProjectFilesUnlockSendResponse>(`/api/projects/${id}/files/unlock/send`, {
          method: 'POST',
          body: jsonBody({ password }),
        }),
      verifyCode: (id: string, code: string) =>
        request<ProjectFilesUnlockVerifyResponse>(`/api/projects/${id}/files/unlock/verify`, {
          method: 'POST',
          body: jsonBody({ code }),
        }),
      lock: (id: string, token?: string | null) =>
        request<{ ok: boolean }>(`/api/projects/${id}/files/lock`, {
          method: 'POST',
          body: jsonBody({}),
          headers: token ? { 'x-project-files-token': token } : {},
        }),
      list: (id: string, token: string, dirPath = '') => {
        const query = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
        return request<ProjectFileListResponse>(`/api/projects/${id}/files/list${query}`, {
          headers: { 'x-project-files-token': token },
        });
      },
      read: (id: string, token: string, filePath: string) =>
        request<ProjectFileResponse>(
          `/api/projects/${id}/files/content?path=${encodeURIComponent(filePath)}`,
          {
            headers: { 'x-project-files-token': token },
          },
        ),
      write: (id: string, token: string, filePath: string, content: string) =>
        request<ProjectFileResponse>(`/api/projects/${id}/files/content`, {
          method: 'PUT',
          body: jsonBody({ path: filePath, content }),
          headers: { 'x-project-files-token': token },
        }),
      setBackup: (id: string, token: string, filePath: string, enabled: boolean) =>
        request<{ path: string; enabled: boolean; backupFiles: string[] }>(
          `/api/projects/${id}/files/backup`,
          {
            method: 'PUT',
            body: jsonBody({ path: filePath, enabled }),
            headers: { 'x-project-files-token': token },
          },
        ),
    },
    deployment: (id: string, deploymentId: string) =>
      request<DeploymentDto>(`/api/projects/${id}/deployments/${deploymentId}`),
    logs: (id: string, params: Record<string, string | number | undefined> = {}) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== '') query.set(key, String(value));
      }
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request<LogsResponse>(`/api/projects/${id}/logs${suffix}`);
    },
    logsDownloadUrl: (id: string, types?: string) =>
      `/api/projects/${id}/logs/download${types ? `?types=${encodeURIComponent(types)}` : ''}`,
    metrics: (id: string, hours = 6) =>
      request<ProjectMetricsResponse>(`/api/projects/${id}/metrics?hours=${hours}`),
    sessions: (id: string) => request<ProcessSessionDto[]>(`/api/projects/${id}/sessions`),
    gitStatus: (id: string) => request<GitStatus>(`/api/projects/${id}/git/status`),
    gitBranches: (id: string) => request<GitBranch[]>(`/api/projects/${id}/git/branches`),
  },
  deployments: {
    list: () => request<DeploymentDto[]>('/api/deployments'),
    get: (id: string) => request<DeploymentDto>(`/api/deployments/${id}`),
  },
  logs: {
    recent: (params: Record<string, string | number | undefined> = {}) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== '') query.set(key, String(value));
      }
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return request<LogsResponse & { logs: Array<LogsResponse['logs'][number] & { projectName?: string | null }> }>(
        `/api/logs${suffix}`,
      );
    },
  },
  settings: {
    get: () => request<ManagerSettings>('/api/settings'),
    update: (patch: Partial<ManagerSettings>) =>
      request<ManagerSettings>('/api/settings', {
        method: 'PATCH',
        body: jsonBody(patch),
      }),
    prepareDatabaseDump: () =>
      request<DatabaseDumpDto>('/api/settings/database-dump', {
        method: 'POST',
        body: jsonBody({}),
      }),
    runMaintenance: () =>
      request<MaintenanceRunResult>('/api/settings/maintenance', {
        method: 'POST',
        body: jsonBody({}),
      }),
  },
  health: () => request<{ status: string; name: string; version: string }>('/api/health'),
  system: () => request<SystemDetails>('/api/system'),
  uptime: {
    status: () => request<UptimeStatusResponse>('/api/uptime/status'),
    stats: (from: string, to: string) => {
      const query = new URLSearchParams({ from, to });
      return request<UptimeStatsDto>(`/api/uptime/stats?${query.toString()}`);
    },
    timeline: (from: string, to: string) => {
      const query = new URLSearchParams({ from, to });
      return request<UptimeTimelineResponse>(`/api/uptime/timeline?${query.toString()}`);
    },
    history: (from: string, to: string, page: number, limit = 50) => {
      const query = new URLSearchParams({
        from,
        to,
        page: String(page),
        limit: String(limit),
      });
      return request<UptimeHistoryResponse>(`/api/uptime/history?${query.toString()}`);
    },
    updateSettings: (patch: Partial<UptimeSettingsDto>) =>
      request<UptimeSettingsDto>('/api/uptime/settings', {
        method: 'PATCH',
        body: jsonBody(patch),
      }),
    checkNow: () =>
      request<{ check: UptimeCheckDto }>('/api/uptime/check', {
        method: 'POST',
        body: jsonBody({}),
      }),
  },
  firewall: {
    twoFactor: {
      status: () =>
        request<FirewallTwoFactorStatusResponse>('/api/firewall/2fa/status', {
          headers: firewallHeaders(),
        }),
      send: () =>
        request<FirewallTwoFactorSendResponse>('/api/firewall/2fa/send', {
          method: 'POST',
          body: jsonBody({}),
        }),
      verify: (code: string) =>
        request<FirewallTwoFactorVerifyResponse>('/api/firewall/2fa/verify', {
          method: 'POST',
          body: jsonBody({ code }),
        }),
      lock: () =>
        request<{ ok: boolean }>('/api/firewall/2fa/lock', {
          method: 'POST',
          headers: firewallHeaders(),
          body: jsonBody({}),
        }),
    },
    status: () =>
      request<UfwStatusResponse>('/api/firewall/status', {
        headers: firewallHeaders(),
      }),
    discover: () =>
      request<FirewallDiscoveryResponse>('/api/firewall/discover', {
        headers: firewallHeaders(),
      }),
    enable: () =>
      request<FirewallDiscoveryResponse>('/api/firewall/enable', {
        method: 'POST',
        headers: firewallHeaders(),
        body: jsonBody({}),
      }),
    reload: () =>
      request<FirewallDiscoveryResponse>('/api/firewall/reload', {
        method: 'POST',
        headers: firewallHeaders(),
        body: jsonBody({}),
      }),
    updateDefaults: (payload: UfwDefaultsInput) =>
      request<FirewallDiscoveryResponse>('/api/firewall/defaults', {
        method: 'PATCH',
        headers: firewallHeaders(),
        body: jsonBody(payload),
      }),
    addRule: (payload: UfwRuleInput) =>
      request<FirewallDiscoveryResponse>('/api/firewall/rules', {
        method: 'POST',
        headers: firewallHeaders(),
        body: jsonBody(payload),
      }),
    deleteRule: (number: number) =>
      request<FirewallDiscoveryResponse>(`/api/firewall/rules/${number}`, {
        method: 'DELETE',
        headers: firewallHeaders(),
      }),
    iptables: {
      addRule: (payload: IptablesRuleInput) =>
        request<FirewallDiscoveryResponse>('/api/firewall/iptables/rules', {
          method: 'POST',
          headers: firewallHeaders(),
          body: jsonBody(payload),
        }),
      replaceRule: (payload: IptablesReplaceInput) =>
        request<FirewallDiscoveryResponse>('/api/firewall/iptables/rules', {
          method: 'PATCH',
          headers: firewallHeaders(),
          body: jsonBody(payload),
        }),
      deleteRule: (payload: IptablesDeleteInput) =>
        request<FirewallDiscoveryResponse>('/api/firewall/iptables/rules', {
          method: 'DELETE',
          headers: firewallHeaders(),
          body: jsonBody(payload),
        }),
      moveRule: (payload: IptablesMoveInput) =>
        request<FirewallDiscoveryResponse>('/api/firewall/iptables/rules/move', {
          method: 'POST',
          headers: firewallHeaders(),
          body: jsonBody(payload),
        }),
      setPolicy: (payload: IptablesPolicyInput) =>
        request<FirewallDiscoveryResponse>('/api/firewall/iptables/policy', {
          method: 'PATCH',
          headers: firewallHeaders(),
          body: jsonBody(payload),
        }),
    },
    nft: {
      addRule: (payload: NftRuleInput) =>
        request<FirewallDiscoveryResponse>('/api/firewall/nft/rules', {
          method: 'POST',
          headers: firewallHeaders(),
          body: jsonBody(payload),
        }),
      deleteRule: (payload: NftDeleteInput) =>
        request<FirewallDiscoveryResponse>('/api/firewall/nft/rules', {
          method: 'DELETE',
          headers: firewallHeaders(),
          body: jsonBody(payload),
        }),
    },
    audit: {
      list: () =>
        request<FirewallAuditEntryDto[]>('/api/firewall/audit', {
          headers: firewallHeaders(),
        }),
      restore: (id: string) =>
        request<FirewallDiscoveryResponse>(`/api/firewall/audit/${id}/restore`, {
          method: 'POST',
          headers: firewallHeaders(),
          body: jsonBody({}),
        }),
    },
  },
  tunnels: {
    status: () => request<CloudflareTunnelStatusResponse>('/api/tunnels/status'),
    sync: () =>
      request<CloudflareTunnelStatusResponse>('/api/tunnels/sync', {
        method: 'POST',
        body: jsonBody({}),
      }),
    addRule: (payload: CloudflareIngressInput) =>
      request<CloudflareTunnelStatusResponse>('/api/tunnels/rules', {
        method: 'POST',
        body: jsonBody(payload),
      }),
    updateRule: (id: string, payload: CloudflareIngressInput) =>
      request<CloudflareTunnelStatusResponse>(`/api/tunnels/rules/${id}`, {
        method: 'PATCH',
        body: jsonBody(payload),
      }),
    deleteRule: (id: string, deleteDns = false) =>
      request<CloudflareTunnelStatusResponse>(
        `/api/tunnels/rules/${id}?deleteDns=${deleteDns ? 'true' : 'false'}`,
        { method: 'DELETE' },
      ),
  },
  groups: {
    list: () => request<ProjectGroupDto[]>('/api/groups'),
    reorderList: (ids: string[]) =>
      request<ProjectGroupDto[]>('/api/groups/order', {
        method: 'PUT',
        body: jsonBody({ ids }),
      }),
    create: (payload: ProjectGroupInput) =>
      request<ProjectGroupDto>('/api/groups', {
        method: 'POST',
        body: jsonBody(payload),
      }),
    update: (id: string, payload: Partial<ProjectGroupInput>) =>
      request<ProjectGroupDto>(`/api/groups/${id}`, {
        method: 'PATCH',
        body: jsonBody(payload),
      }),
    delete: (id: string) =>
      request<{ ok: boolean }>(`/api/groups/${id}`, {
        method: 'DELETE',
        body: jsonBody({}),
      }),
    reorder: (id: string, projectIds: string[]) =>
      request<ProjectGroupDto>(`/api/groups/${id}/reorder`, {
        method: 'POST',
        body: jsonBody({ projectIds }),
      }),
    start: (id: string, runnerSelections?: Record<string, string[]>) =>
      request<ProjectGroupActionResult>(`/api/groups/${id}/start`, {
        method: 'POST',
        body: jsonBody(runnerSelections ? { runnerSelections } : {}),
      }),
    stop: (id: string) =>
      request<ProjectGroupActionResult>(`/api/groups/${id}/stop`, {
        method: 'POST',
        body: jsonBody({}),
      }),
    restart: (id: string, runnerSelections?: Record<string, string[]>) =>
      request<ProjectGroupActionResult>(`/api/groups/${id}/restart`, {
        method: 'POST',
        body: jsonBody(runnerSelections ? { runnerSelections } : {}),
      }),
  },
};
