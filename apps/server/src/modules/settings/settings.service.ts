import type { ManagerSettings } from '@server-manager/shared';
import { z } from 'zod';
import { config } from '../../config.js';
import { logger } from '../../lib/logger.js';
import { getSetting, setSetting } from './settings.repository.js';

const SETTINGS_KEY = 'manager';

const settingsSchema = z.object({
  logRetentionDays: z.number().int().min(1).max(365),
  logMaxFileBytes: z.number().int().min(65_536).max(500 * 1024 * 1024),
  logMaxFiles: z.number().int().min(1).max(100),
  metricsRetentionHours: z.number().int().min(1).max(24 * 90),
  autoRestartEnabled: z.boolean(),
  defaultStopTimeoutMs: z.number().int().min(500).max(120_000),
  firewallTwoFactorEmail: z.union([z.literal(''), z.string().trim().email().max(320)]),
});

export const defaultSettings: ManagerSettings = {
  logRetentionDays: config.logRetentionDays,
  logMaxFileBytes: config.logMaxFileBytes,
  logMaxFiles: config.logMaxFiles,
  metricsRetentionHours: config.metricsRetentionHours,
  autoRestartEnabled: true,
  defaultStopTimeoutMs: config.defaultStopTimeoutMs,
  firewallTwoFactorEmail: '',
};

export class SettingsService {
  private current: ManagerSettings = defaultSettings;

  async load(): Promise<ManagerSettings> {
    const stored = await getSetting<Partial<ManagerSettings>>(SETTINGS_KEY);
    const candidate = { ...defaultSettings, ...(stored ?? {}) };
    const parsed = settingsSchema.safeParse(candidate);
    if (!parsed.success) {
      logger.warn({ issues: parsed.error.issues }, 'stored settings invalid; using defaults');
      this.current = defaultSettings;
    } else {
      this.current = parsed.data;
    }
    return this.current;
  }

  get(): ManagerSettings {
    return this.current;
  }

  async update(patch: Partial<ManagerSettings>): Promise<ManagerSettings> {
    const parsed = settingsSchema.parse({ ...this.current, ...patch });
    this.current = parsed;
    await setSetting(SETTINGS_KEY, parsed);
    return parsed;
  }
}
