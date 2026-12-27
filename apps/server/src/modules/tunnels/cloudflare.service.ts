import type {
  CloudflareIngressInput,
  CloudflareIngressRule,
  CloudflareTunnelConnection,
  CloudflareTunnelStatusResponse,
} from '@server-manager/shared';
import { config } from '../../config.js';
import type { CloudflareTunnelRouteRow } from '../../db/schema.js';
import { AppError, ConflictError, NotFoundError } from '../../lib/errors.js';
import { taskRegistry } from '../../lib/task-registry.js';
import {
  deleteTunnelRouteRow,
  findTunnelRouteRow,
  insertTunnelRouteRow,
  listTunnelRouteRows,
  replaceAllTunnelRouteRows,
  updateTunnelRouteRow,
} from './tunnels.repository.js';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';
const CF_TIMEOUT_MS = 15_000;

interface CfApiResponse<T> {
  success: boolean;
  errors?: Array<{ code?: number; message?: string }>;
  result: T;
}

interface CfTunnelApi {
  id: string;
  name: string;
  status?: 'healthy' | 'degraded' | 'inactive' | 'down';
  connections?: Array<{
    id?: string;
    client_id?: string;
    client_version?: string;
    origin_ip?: string;
    opened_at?: string;
    colo_name?: string;
  }>;
}

interface CfRawIngressEntry {
  hostname?: string;
  path?: string;
  service: string;
  originRequest?: {
    noTLSVerify?: boolean;
    httpHostHeader?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface CfTunnelConfigApi {
  config?: {
    ingress?: CfRawIngressEntry[];
    [key: string]: unknown;
  } | null;
}

interface CfZone {
  id: string;
  name: string;
}

interface CfDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
}

export class CloudflareTunnelService {
  private queue: Promise<unknown> = Promise.resolve();
  private cachedMeta: {
    tunnelName: string | null;
    status: 'healthy' | 'degraded' | 'inactive' | 'down' | null;
    connections: CloudflareTunnelConnection[];
    catchAllService: string;
  } = {
    tunnelName: null,
    status: null,
    connections: [],
    catchAllService: 'http_status:404',
  };

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private getCredentials(): { accountId: string; tunnelId: string; apiToken: string } | null {
    const { accountId, tunnelId, apiToken } = config.cloudflare;
    if (!accountId || !tunnelId || !apiToken) return null;
    return { accountId, tunnelId, apiToken };
  }

  private requireCredentials(): { accountId: string; tunnelId: string; apiToken: string } {
    const creds = this.getCredentials();
    if (!creds) {
      throw new AppError(
        'Cloudflare Tunnel is not configured. Set SERVER_MANAGER_CF_ACCOUNT_ID, SERVER_MANAGER_CF_TUNNEL_ID, and SERVER_MANAGER_CF_API_TOKEN in .env.',
        { statusCode: 503, code: 'cloudflare_not_configured' },
      );
    }
    return creds;
  }

  private async cfFetch<T>(
    path: string,
    apiToken: string,
    init: RequestInit = {},
  ): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${CF_API_BASE}${path}`, {
        ...init,
        signal: AbortSignal.timeout(CF_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
          ...init.headers,
        },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Cloudflare API request failed';
      throw new AppError(`Cloudflare API unreachable: ${message}`, {
        statusCode: 502,
        code: 'cloudflare_unreachable',
      });
    }

    const body = (await response.json().catch(() => null)) as CfApiResponse<T> | null;
    if (!response.ok || !body?.success) {
      const cfMsg =
        body?.errors?.map((e) => e.message).filter(Boolean).join('; ') ||
        `Cloudflare API returned HTTP ${response.status}`;
      throw new AppError(cfMsg, {
        statusCode: response.status >= 400 && response.status < 500 ? response.status : 502,
        code: 'cloudflare_api_error',
      });
    }

    return body.result;
  }

  private async readCurrentConfig(accountId: string, tunnelId: string, apiToken: string) {
    const [tunnel, cfg] = await Promise.all([
      this.cfFetch<CfTunnelApi>(`/accounts/${accountId}/cfd_tunnel/${tunnelId}`, apiToken),
      this.cfFetch<CfTunnelConfigApi>(
        `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`,
        apiToken,
      ),
    ]);

    const rawConfig = cfg?.config ? { ...cfg.config } : {};
    const ingress = Array.isArray(rawConfig.ingress) ? [...rawConfig.ingress] : [];
    const catchAll =
      ingress.length > 0 && !ingress[ingress.length - 1]?.hostname
        ? (ingress[ingress.length - 1] as CfRawIngressEntry)
        : { service: 'http_status:404' };
    const hostnameEntries = ingress.filter((entry) => Boolean(entry.hostname));

    return { tunnel, rawConfig, hostnameEntries, catchAll };
  }

  private cacheTunnelMeta(tunnel: CfTunnelApi, catchAll: CfRawIngressEntry): void {
    this.cachedMeta = {
      tunnelName: tunnel.name ?? null,
      status: tunnel.status ?? 'inactive',
      connections: (tunnel.connections ?? []).map((c, idx) => ({
        id: c.id ?? String(idx),
        clientId: c.client_id ?? '',
        clientVersion: c.client_version ?? '',
        originIp: c.origin_ip ?? '',
        openedAt: c.opened_at ?? '',
        coloName: c.colo_name ?? '',
      })),
      catchAllService: catchAll.service,
    };
  }

  private rowsToStatusResponse(rows: CloudflareTunnelRouteRow[]): CloudflareTunnelStatusResponse {
    const creds = this.getCredentials();
    const rules: CloudflareIngressRule[] = rows.map((row, index) => ({
      id: row.id,
      index,
      hostname: row.hostname,
      path: row.path ?? null,
      service: row.service,
      noTlsVerify: Boolean(row.noTlsVerify),
      httpHostHeader: row.httpHostHeader ?? null,
      sortOrder: row.sortOrder,
      syncedAt: row.syncedAt ? row.syncedAt.toISOString() : null,
    }));

    let lastSyncedAt: string | null = null;
    for (const row of rows) {
      if (row.syncedAt) {
        const iso = row.syncedAt.toISOString();
        if (!lastSyncedAt || iso > lastSyncedAt) lastSyncedAt = iso;
      }
    }

    return {
      configured: Boolean(creds),
      configError: creds
        ? null
        : 'Set SERVER_MANAGER_CF_ACCOUNT_ID, SERVER_MANAGER_CF_TUNNEL_ID, and SERVER_MANAGER_CF_API_TOKEN in .env and restart server-manager.',
      tunnelId: creds?.tunnelId ?? null,
      tunnelName: this.cachedMeta.tunnelName,
      status: this.cachedMeta.status,
      connections: this.cachedMeta.connections,
      rules,
      catchAllService: this.cachedMeta.catchAllService,
      lastSyncedAt,
    };
  }

  private buildRawEntry(input: CloudflareIngressInput): CfRawIngressEntry {
    const entry: CfRawIngressEntry = {
      hostname: input.hostname.trim().toLowerCase(),
      service: input.service.trim(),
    };
    const path = input.path?.trim();
    if (path) {
      entry.path = path.startsWith('/') ? path : `/${path}`;
    }
    const originRequest: NonNullable<CfRawIngressEntry['originRequest']> = {};
    if (input.noTlsVerify) originRequest.noTLSVerify = true;
    if (input.httpHostHeader?.trim()) {
      originRequest.httpHostHeader = input.httpHostHeader.trim();
    }
    if (Object.keys(originRequest).length > 0) {
      entry.originRequest = originRequest;
    }
    return entry;
  }

  private normalizeRouteInput(input: CloudflareIngressInput) {
    const hostname = input.hostname.trim().toLowerCase();
    const rawPath = input.path?.trim();
    const path = rawPath ? (rawPath.startsWith('/') ? rawPath : `/${rawPath}`) : null;
    const service = input.service.trim();
    const noTlsVerify = Boolean(input.noTlsVerify);
    const httpHostHeader = input.httpHostHeader?.trim() || null;
    return { hostname, path, service, noTlsVerify, httpHostHeader };
  }

  private rowToRawEntry(row: CloudflareTunnelRouteRow): CfRawIngressEntry {
    const entry: CfRawIngressEntry = {
      hostname: row.hostname,
      service: row.service,
    };
    if (row.path) entry.path = row.path;
    const originRequest: NonNullable<CfRawIngressEntry['originRequest']> = {};
    if (row.noTlsVerify) originRequest.noTLSVerify = true;
    if (row.httpHostHeader) originRequest.httpHostHeader = row.httpHostHeader;
    if (Object.keys(originRequest).length > 0) {
      entry.originRequest = originRequest;
    }
    return entry;
  }

  private async findZoneForHostname(hostname: string, apiToken: string): Promise<CfZone | null> {
    const zones = await this.cfFetch<CfZone[]>('/zones?status=active&per_page=50', apiToken);
    const lower = hostname.toLowerCase();
    let best: CfZone | null = null;
    for (const zone of zones) {
      const zName = zone.name.toLowerCase();
      if (lower === zName || lower.endsWith(`.${zName}`)) {
        if (!best || zName.length > best.name.length) {
          best = zone;
        }
      }
    }
    return best;
  }

  private async upsertTunnelCname(
    hostname: string,
    tunnelId: string,
    apiToken: string,
  ): Promise<void> {
    const zone = await this.findZoneForHostname(hostname, apiToken);
    if (!zone) {
      throw new AppError(
        `No active Cloudflare zone found for ${hostname}. Ensure your API token has Zone:DNS:Edit or create the CNAME manually.`,
        { statusCode: 400, code: 'cloudflare_zone_not_found' },
      );
    }
    const target = `${tunnelId}.cfargotunnel.com`;
    const existing = await this.cfFetch<CfDnsRecord[]>(
      `/zones/${zone.id}/dns_records?name=${encodeURIComponent(hostname)}`,
      apiToken,
    );

    if (existing.length > 0) {
      const cname = existing.find((r) => r.type === 'CNAME');
      if (!cname) {
        throw new ConflictError(
          `A non-CNAME DNS record (${existing[0]?.type}) already exists for ${hostname}`,
        );
      }
      if (cname.content !== target) {
        await this.cfFetch(
          `/zones/${zone.id}/dns_records/${cname.id}`,
          apiToken,
          {
            method: 'PATCH',
            body: JSON.stringify({ type: 'CNAME', name: hostname, content: target, proxied: true, ttl: 1 }),
          },
        );
      }
      return;
    }

    await this.cfFetch(`/zones/${zone.id}/dns_records`, apiToken, {
      method: 'POST',
      body: JSON.stringify({
        type: 'CNAME',
        name: hostname,
        content: target,
        proxied: true,
        ttl: 1,
      }),
    });
  }

  private async removeTunnelCname(
    hostname: string,
    tunnelId: string,
    apiToken: string,
  ): Promise<void> {
    const zone = await this.findZoneForHostname(hostname, apiToken).catch(() => null);
    if (!zone) return;
    const target = `${tunnelId}.cfargotunnel.com`;
    const existing = await this.cfFetch<CfDnsRecord[]>(
      `/zones/${zone.id}/dns_records?type=CNAME&name=${encodeURIComponent(hostname)}`,
      apiToken,
    ).catch(() => []);
    for (const rec of existing) {
      if (rec.content === target) {
        await this.cfFetch(`/zones/${zone.id}/dns_records/${rec.id}`, apiToken, {
          method: 'DELETE',
        }).catch(() => undefined);
      }
    }
  }

  /**
   * Reads tunnel routes from the local database only — does NOT contact Cloudflare.
   */
  async getStatus(): Promise<CloudflareTunnelStatusResponse> {
    const rows = await listTunnelRouteRows();
    return this.rowsToStatusResponse(rows);
  }

  /**
   * Explicitly pulls live ingress routes and tunnel status from Cloudflare and
   * updates the local database table.
   */
  syncFromCloudflare(): Promise<CloudflareTunnelStatusResponse> {
    if (taskRegistry.isSystemTaskRunning('tunnelSyncRunning')) {
      return Promise.reject(
        new ConflictError('Cloudflare tunnel sync is already in progress'),
      );
    }
    taskRegistry.setSystemTask('tunnelSyncRunning', true);
    return this.serialize(async () => {
      const { accountId, tunnelId, apiToken } = this.requireCredentials();
      const { tunnel, hostnameEntries, catchAll } = await this.readCurrentConfig(
        accountId,
        tunnelId,
        apiToken,
      );
      this.cacheTunnelMeta(tunnel, catchAll);

      const now = new Date();
      await replaceAllTunnelRouteRows(
        hostnameEntries.map((entry) => ({
          hostname: (entry.hostname ?? '').trim().toLowerCase(),
          path: entry.path?.trim() || null,
          service: entry.service,
          noTlsVerify: Boolean(entry.originRequest?.noTLSVerify),
          httpHostHeader: entry.originRequest?.httpHostHeader?.trim() || null,
        })),
        now,
      );

      const rows = await listTunnelRouteRows();
      return this.rowsToStatusResponse(rows);
    }).finally(() => {
      taskRegistry.setSystemTask('tunnelSyncRunning', false);
    });
  }

  addRule(input: CloudflareIngressInput): Promise<CloudflareTunnelStatusResponse> {
    return this.serialize(async () => {
      const { accountId, tunnelId, apiToken } = this.requireCredentials();
      const normalized = this.normalizeRouteInput(input);
      const existingRows = await listTunnelRouteRows();

      const duplicate = existingRows.some(
        (r) =>
          r.hostname.toLowerCase() === normalized.hostname &&
          (r.path ?? null) === normalized.path,
      );
      if (duplicate) {
        throw new ConflictError(
          `An endpoint for ${normalized.hostname}${normalized.path ?? ''} already exists`,
        );
      }

      const { tunnel, rawConfig, catchAll } = await this.readCurrentConfig(
        accountId,
        tunnelId,
        apiToken,
      );
      this.cacheTunnelMeta(tunnel, catchAll);

      if (input.syncDns && normalized.hostname) {
        await this.upsertTunnelCname(normalized.hostname, tunnelId, apiToken);
      }

      const newEntry = this.buildRawEntry(input);
      const nextHostnameEntries = [
        ...existingRows.map((row) => this.rowToRawEntry(row)),
        newEntry,
      ];
      await this.cfFetch(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, apiToken, {
        method: 'PUT',
        body: JSON.stringify({
          config: {
            ...rawConfig,
            ingress: [...nextHostnameEntries, catchAll],
          },
        }),
      });

      await insertTunnelRouteRow({
        ...normalized,
        syncedAt: new Date(),
      });

      const rows = await listTunnelRouteRows();
      return this.rowsToStatusResponse(rows);
    });
  }

  updateRule(
    id: string,
    input: CloudflareIngressInput,
  ): Promise<CloudflareTunnelStatusResponse> {
    return this.serialize(async () => {
      const { accountId, tunnelId, apiToken } = this.requireCredentials();
      const existing = await findTunnelRouteRow(id);
      if (!existing) {
        throw new NotFoundError('Tunnel endpoint route not found');
      }

      const normalized = this.normalizeRouteInput(input);
      const existingRows = await listTunnelRouteRows();
      const duplicate = existingRows.some(
        (r) =>
          r.id !== id &&
          r.hostname.toLowerCase() === normalized.hostname &&
          (r.path ?? null) === normalized.path,
      );
      if (duplicate) {
        throw new ConflictError(
          `An endpoint for ${normalized.hostname}${normalized.path ?? ''} already exists`,
        );
      }

      const { tunnel, rawConfig, catchAll } = await this.readCurrentConfig(
        accountId,
        tunnelId,
        apiToken,
      );
      this.cacheTunnelMeta(tunnel, catchAll);

      if (input.syncDns && normalized.hostname) {
        await this.upsertTunnelCname(normalized.hostname, tunnelId, apiToken);
      }

      const updatedEntry = this.buildRawEntry(input);
      const nextHostnameEntries = existingRows.map((row) =>
        row.id === id ? updatedEntry : this.rowToRawEntry(row),
      );

      await this.cfFetch(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, apiToken, {
        method: 'PUT',
        body: JSON.stringify({
          config: {
            ...rawConfig,
            ingress: [...nextHostnameEntries, catchAll],
          },
        }),
      });

      await updateTunnelRouteRow(id, {
        ...normalized,
        syncedAt: new Date(),
      });

      const rows = await listTunnelRouteRows();
      return this.rowsToStatusResponse(rows);
    });
  }

  deleteRule(id: string, deleteDns = false): Promise<CloudflareTunnelStatusResponse> {
    return this.serialize(async () => {
      const { accountId, tunnelId, apiToken } = this.requireCredentials();
      const target = await findTunnelRouteRow(id);
      if (!target) {
        throw new NotFoundError('Tunnel endpoint route not found');
      }

      const existingRows = await listTunnelRouteRows();
      const remainingRows = existingRows.filter((row) => row.id !== id);

      const { tunnel, rawConfig, catchAll } = await this.readCurrentConfig(
        accountId,
        tunnelId,
        apiToken,
      );
      this.cacheTunnelMeta(tunnel, catchAll);

      const nextHostnameEntries = remainingRows.map((row) => this.rowToRawEntry(row));
      await this.cfFetch(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, apiToken, {
        method: 'PUT',
        body: JSON.stringify({
          config: {
            ...rawConfig,
            ingress: [...nextHostnameEntries, catchAll],
          },
        }),
      });

      if (deleteDns && target.hostname) {
        const stillUsed = remainingRows.some(
          (r) => r.hostname.toLowerCase() === target.hostname.toLowerCase(),
        );
        if (!stillUsed) {
          await this.removeTunnelCname(target.hostname, tunnelId, apiToken);
        }
      }

      await deleteTunnelRouteRow(id);

      const rows = await listTunnelRouteRows();
      return this.rowsToStatusResponse(rows);
    });
  }
}
