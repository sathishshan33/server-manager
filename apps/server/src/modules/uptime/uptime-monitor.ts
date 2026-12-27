import type {
  UptimeCheckDto,
  UptimeCurrentStatus,
  UptimeNetworkState,
  UptimeSettingsDto,
} from '@server-manager/shared';
import { ConflictError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { taskRegistry } from '../../lib/task-registry.js';
import {
  countUptimeChecks,
  getLatestSuccessfulUptimeCheck,
  getLatestUptimeCheck,
  insertUptimeCheck,
  toUptimeCheckDto,
} from './uptime.repository.js';
import {
  defaultUptimeSettings,
  loadUptimeSettings,
  saveUptimeSettings,
  uptimeSettingsSchema,
} from './uptime-settings.js';

interface NetworkCheckResult {
  network: UptimeNetworkState;
  responseTimeMs: number | null;
  error: string | null;
}

export class UptimeMonitor {
  private settings: UptimeSettingsDto = defaultUptimeSettings;
  private timer: NodeJS.Timeout | null = null;
  private nextCheckAt: Date | null = null;
  private checking = false;
  private started = false;
  private lastKnownNetwork: UptimeNetworkState | null = null;

  async start(): Promise<void> {
    if (this.started) return;
    this.settings = await loadUptimeSettings();
    this.started = true;

    const latest = await getLatestUptimeCheck().catch(() => null);
    this.lastKnownNetwork = latest?.network ?? null;

    if (this.settings.enabled) {
      const intervalMs = this.settings.intervalSeconds * 1000;
      const due = !latest || Date.now() - latest.checkedAt.getTime() >= intervalMs;
      if (due) {
        void this.runCheck(false).catch((error: unknown) => {
          logger.error({ err: error }, 'initial uptime check failed');
        });
      }
      this.scheduleNext();
      logger.info(
        {
          intervalSeconds: this.settings.intervalSeconds,
          endpoint: this.settings.endpoint || null,
        },
        'uptime monitor started',
      );
    } else {
      logger.info('uptime monitor is disabled');
    }
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextCheckAt = null;
    this.started = false;
  }

  getSettings(): UptimeSettingsDto {
    return this.settings;
  }

  async updateSettings(patch: Partial<UptimeSettingsDto>): Promise<UptimeSettingsDto> {
    const next = uptimeSettingsSchema.parse({ ...this.settings, ...patch });
    this.settings = await saveUptimeSettings(next);

    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextCheckAt = null;

    if (this.settings.enabled) {
      this.scheduleNext();
    }
    if (this.started) {
      logger.info(
        {
          enabled: this.settings.enabled,
          intervalSeconds: this.settings.intervalSeconds,
          endpoint: this.settings.endpoint || null,
        },
        'uptime monitor settings updated',
      );
    }
    return this.settings;
  }

  async runNow(): Promise<UptimeCheckDto> {
    const row = await this.runCheck(true);
    return toUptimeCheckDto(row);
  }

  async getCurrentStatus(): Promise<UptimeCurrentStatus> {
    const [latest, lastSuccess, totalChecks] = await Promise.all([
      getLatestUptimeCheck(),
      getLatestSuccessfulUptimeCheck(),
      countUptimeChecks(),
    ]);
    const latestDto = latest ? toUptimeCheckDto(latest) : null;
    const maxAgeMs = Math.max(this.settings.intervalSeconds * 2_000, 3 * 60_000);
    const recent = latest ? Date.now() - latest.checkedAt.getTime() <= maxAgeMs : false;

    return {
      server: recent && this.settings.enabled ? 'up' : 'unknown',
      network: latestDto?.network ?? 'unknown',
      schedulerActive: this.started && this.settings.enabled && this.timer !== null,
      lastCheckAt: latestDto?.checkedAt ?? null,
      lastCheck: latestDto,
      lastSuccessAt: lastSuccess ? lastSuccess.checkedAt.toISOString() : null,
      nextCheckAt: this.settings.enabled ? this.nextCheckAt?.toISOString() ?? null : null,
      totalChecks,
    };
  }

  private scheduleNext(): void {
    if (!this.started || !this.settings.enabled) {
      this.nextCheckAt = null;
      return;
    }
    const intervalMs = this.settings.intervalSeconds * 1000;
    const now = Date.now();
    let next = Math.ceil(now / intervalMs) * intervalMs;
    if (next - now < 1_000) next += intervalMs;
    this.nextCheckAt = new Date(next);

    this.timer = setTimeout(() => {
      this.timer = null;
      void this.runCheck(false)
        .catch((error: unknown) => {
          logger.error({ err: error }, 'uptime scheduled check failed');
        })
        .finally(() => {
          this.scheduleNext();
        });
    }, Math.max(1_000, next - now));
    this.timer.unref();
  }

  private async runCheck(manual: boolean) {
    if (this.checking) {
      throw new ConflictError('An uptime check is already running');
    }
    this.checking = true;
    taskRegistry.setSystemTask('uptimeCheckRunning', true);
    try {
      const checkedAt = new Date();
      const result = await this.performNetworkCheck();
      const row = await insertUptimeCheck({
        checkedAt,
        network: result.network,
        responseTimeMs: result.responseTimeMs,
        error: result.error,
        intervalSeconds: this.settings.intervalSeconds,
      });
      if (this.lastKnownNetwork !== result.network) {
        const message = `Uptime network state: ${this.lastKnownNetwork ?? 'unknown'} -> ${result.network}`;
        if (result.network === 'down') logger.warn({ error: result.error }, message);
        else logger.info(message);
      }
      this.lastKnownNetwork = result.network;
      logger.debug(
        { manual, network: result.network, responseTimeMs: result.responseTimeMs },
        'uptime check recorded',
      );
      return row;
    } finally {
      this.checking = false;
      taskRegistry.setSystemTask('uptimeCheckRunning', false);
    }
  }

  private async performNetworkCheck(): Promise<NetworkCheckResult> {
    const endpoint = this.settings.endpoint.trim();
    if (!endpoint) {
      return {
        network: 'unknown',
        responseTimeMs: null,
        error: 'No uptime endpoint configured',
      };
    }

    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      return { network: 'unknown', responseTimeMs: null, error: 'Invalid uptime endpoint URL' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return {
        network: 'unknown',
        responseTimeMs: null,
        error: 'Uptime endpoint must use http or https',
      };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.settings.timeoutMs);
    const start = performance.now();
    try {
      const response = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': 'Server-manager-Uptime/1.0',
          Accept: 'text/plain, */*',
          'Cache-Control': 'no-cache',
        },
      });
      const responseTimeMs = Math.round(performance.now() - start);
      const body = await readCappedBody(response, 4_096);
      if (response.status !== 200) {
        return {
          network: 'down',
          responseTimeMs,
          error: `HTTP ${response.status}: ${response.statusText || 'non-200 response'}`.slice(
            0,
            500,
          ),
        };
      }
      if (body.trim() !== 'OK') {
        return {
          network: 'down',
          responseTimeMs,
          error: `Unexpected response body: "${body.slice(0, 120)}"`,
        };
      }
      return { network: 'ok', responseTimeMs, error: null };
    } catch (error) {
      const message =
        error instanceof Error && error.name === 'AbortError'
          ? `Request timed out after ${this.settings.timeoutMs}ms`
          : error instanceof Error
            ? error.message
            : String(error);
      return { network: 'down', responseTimeMs: null, error: message.slice(0, 500) };
    } finally {
      clearTimeout(timeout);
    }
  }
}

async function readCappedBody(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const remaining = maxBytes - total;
        if (value.byteLength >= remaining) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
          await reader.cancel().catch(() => undefined);
          break;
        }
        chunks.push(value);
        total += value.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString('utf8');
}
