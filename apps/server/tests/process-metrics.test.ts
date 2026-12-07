import os from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  normalizeCpuPercent,
  systemCpuCoreUsage,
  systemCpuPercent,
} from '../src/lib/process-metrics.js';

describe('process metrics', () => {
  it('normalizes multi-core CPU ticks to 0-100% of host capacity', () => {
    // 120 ticks in 1 second = 1.2 cores used; on a 4-core host that is 30%.
    expect(normalizeCpuPercent(120, 1, 4)).toBe(30);
    // Clamps to 100% even if ticks exceed theoretical core * elapsed capacity.
    expect(normalizeCpuPercent(1000, 1, 4)).toBe(100);
    // Never goes negative.
    expect(normalizeCpuPercent(-10, 1, 4)).toBe(0);
  });

  it('returns consistent cached core usage across concurrent client calls', () => {
    const first = systemCpuCoreUsage();
    const second = systemCpuCoreUsage();
    const overall = systemCpuPercent();

    expect(first.cores).toHaveLength(os.cpus().length);
    expect(second).toEqual(first);
    expect(overall).toBe(first.usagePercent);
    expect(first.usagePercent).toBeGreaterThanOrEqual(0);
    expect(first.usagePercent).toBeLessThanOrEqual(100);
    for (const core of first.cores) {
      expect(core).toBeGreaterThanOrEqual(0);
      expect(core).toBeLessThanOrEqual(100);
    }
  });
});
