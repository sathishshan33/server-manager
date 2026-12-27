import { describe, expect, it } from 'vitest';
import type { UptimeCheckRow } from '../src/db/schema.js';
import {
  buildUptimeTimeline,
  calculateUptimeStats,
} from '../src/modules/uptime/uptime-analytics.js';

const base = Date.UTC(2026, 0, 1, 0, 0, 0);

function row(
  offsetSeconds: number,
  intervalSeconds: number,
  network: 'ok' | 'down' | 'unknown' = 'ok',
  responseTimeMs: number | null = 20,
): UptimeCheckRow {
  return {
    id: offsetSeconds + 1,
    checkedAt: new Date(base + offsetSeconds * 1000),
    network,
    responseTimeMs,
    error: network === 'down' ? 'timeout' : null,
    intervalSeconds,
  };
}

describe('uptime analytics', () => {
  it('treats a regular one-minute schedule as continuous uptime', () => {
    const rows = [row(0, 60), row(60, 60), row(120, 60)];
    const stats = calculateUptimeStats(rows, new Date(base), new Date(base + 180_000));

    expect(stats.uptime.serverUptimePercent).toBe(100);
    expect(stats.counts.missingChecks).toBe(0);
    expect(stats.gaps).toHaveLength(0);
    expect(stats.intervalSegments).toHaveLength(1);
    expect(stats.network.averageResponseTimeMs).toBe(20);
  });

  it('keeps old 10-minute history weighted correctly after switching to one minute', () => {
    const rows = [
      row(0, 600),
      row(600, 600),
      row(1_200, 600),
      row(1_260, 60),
      row(1_320, 60),
    ];
    const stats = calculateUptimeStats(rows, new Date(base), new Date(base + 1_380_000));

    expect(stats.uptime.serverUptimePercent).toBe(100);
    expect(stats.counts.missingChecks).toBe(0);
    expect(stats.intervalSegments.map((segment) => segment.intervalSeconds)).toEqual([600, 60]);
    expect(stats.intervalSegments.map((segment) => segment.checks)).toEqual([3, 2]);
  });

  it('does not invent a gap when the interval becomes longer', () => {
    const rows = [row(0, 60), row(600, 600)];
    const stats = calculateUptimeStats(rows, new Date(base), new Date(base + 1_200_000));

    expect(stats.gaps).toHaveLength(0);
    expect(stats.counts.missingChecks).toBe(0);
    expect(stats.uptime.serverUptimePercent).toBe(100);
  });

  it('detects unobserved time and keeps it separate from network downtime', () => {
    const rows = [
      row(0, 60, 'ok'),
      row(180, 60, 'down', null),
      row(240, 60, 'down', null),
    ];
    const stats = calculateUptimeStats(rows, new Date(base), new Date(base + 300_000));

    expect(stats.gaps).toHaveLength(1);
    expect(stats.counts.missingChecks).toBe(2);
    expect(stats.uptime.serverUptimePercent).toBe(60);
    expect(stats.network.longestOutageChecks).toBe(2);
    expect(stats.counts.networkFailures).toBe(1);
    expect(stats.incidents).toHaveLength(1);
  });

  it('builds a timeline and network availability from the same interval metadata', () => {
    const rows = [row(0, 60, 'ok'), row(60, 60, 'down', null), row(120, 60, 'ok')];
    const timeline = buildUptimeTimeline(
      rows,
      new Date(base),
      new Date(base + 180_000),
    );

    expect(timeline.points.length).toBeGreaterThan(0);
    const downPoint = timeline.points.find((point) => point.networkUptimePercent === 0);
    expect(downPoint).toBeTruthy();
    expect(timeline.points.filter((point) => point.recordedChecks > 0)).toHaveLength(3);
  });

  it('handles 150,000+ samples without call stack overflow', () => {
    const count = 150_000;
    const rows: UptimeCheckRow[] = new Array(count);
    for (let i = 0; i < count; i += 1) {
      rows[i] = row(i * 60, 60, 'ok', (i % 90) + 5);
    }
    const stats = calculateUptimeStats(rows, new Date(base), new Date(base + count * 60_000));
    expect(stats.counts.recordedChecks).toBe(count);
    expect(stats.network.minResponseTimeMs).toBe(5);
    expect(stats.network.maxResponseTimeMs).toBe(94);
  });
});
