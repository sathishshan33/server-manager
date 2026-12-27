import type {
  UptimeGapDto,
  UptimeIncidentDto,
  UptimeIntervalSegmentDto,
  UptimeStatsDto,
  UptimeTimelinePoint,
  UptimeTimelineResponse,
} from '@server-manager/shared';
import type { UptimeCheckRow } from '../../db/schema.js';

interface Sample {
  ts: number;
  intervalMs: number;
  intervalSeconds: number;
  network: 'ok' | 'down' | 'unknown';
  responseTimeMs: number | null;
  error: string | null;
  checkedAt: Date;
}

function toSamples(rows: UptimeCheckRow[]): Sample[] {
  const mapped: Sample[] = new Array(rows.length);
  let ordered = true;
  let prevTs = -Infinity;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const ts = row.checkedAt.getTime();
    if (ts < prevTs) ordered = false;
    prevTs = ts;
    mapped[i] = {
      ts,
      intervalMs: Math.max(1, row.intervalSeconds) * 1000,
      intervalSeconds: row.intervalSeconds,
      network: row.network,
      responseTimeMs: row.responseTimeMs,
      error: row.error,
      checkedAt: row.checkedAt,
    };
  }
  return ordered ? mapped : mapped.sort((a, b) => a.ts - b.ts);
}

function pct(value: number): number {
  return Math.round(value * 100) / 100;
}

function round(value: number, precision = 1): number {
  const factor = 10 ** precision;
  return Math.round(value * factor) / factor;
}

function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? null;
}

export function calculateUptimeStats(
  rows: UptimeCheckRow[],
  from: Date,
  to: Date,
): UptimeStatsDto {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const samples = toSamples(rows).filter((sample) => sample.ts >= fromMs && sample.ts <= toMs);
  const gaps: UptimeGapDto[] = [];
  const intervalSegments: UptimeIntervalSegmentDto[] = [];
  const incidents: UptimeIncidentDto[] = [];
  let serverUpMs = 0;
  let unknownMs = 0;
  let recordedChecks = samples.length;
  let longestContinuousServerMs = 0;
  let networkOk = 0;
  let networkDown = 0;
  let networkUnknown = 0;
  let networkFailures = 0;
  let previousNetwork: Sample['network'] | null = null;
  const latencies: number[] = [];
  let latencySum = 0;
  let minLatency: number | null = null;
  let maxLatency: number | null = null;

  let currentStreakMs = 0;
  let outageStart: number | null = null;
  let outageEnd: number | null = null;
  let outageChecks = 0;
  let outageDurationMs = 0;
  let outageError: string | null = null;
  let longestOutageMs = 0;
  let longestOutageChecks = 0;

  const flushIncident = () => {
    if (outageStart === null) return;
    const durationMs = Math.max(0, outageDurationMs);
    if (durationMs >= longestOutageMs) {
      longestOutageMs = durationMs;
      longestOutageChecks = outageChecks;
    }
    incidents.push({
      start: new Date(outageStart).toISOString(),
      end: new Date(Math.min(toMs, outageEnd ?? outageStart)).toISOString(),
      durationMs,
      checks: outageChecks,
      error: outageError,
    });
    outageStart = null;
    outageEnd = null;
    outageChecks = 0;
    outageDurationMs = 0;
    outageError = null;
  };

  let segment: UptimeIntervalSegmentDto | null = null;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    if (!sample) continue;
    const clippedMs = Math.max(
      0,
      Math.min(sample.ts + sample.intervalMs, toMs) - Math.max(sample.ts, fromMs),
    );
    serverUpMs += clippedMs;
    currentStreakMs += clippedMs;
    longestContinuousServerMs = Math.max(longestContinuousServerMs, currentStreakMs);

    if (sample.network === 'ok') {
      networkOk += 1;
      if (sample.responseTimeMs !== null) {
        const ms = sample.responseTimeMs;
        latencies.push(ms);
        latencySum += ms;
        if (minLatency === null || ms < minLatency) minLatency = ms;
        if (maxLatency === null || ms > maxLatency) maxLatency = ms;
      }
    } else if (sample.network === 'down') {
      networkDown += 1;
      if (previousNetwork !== 'down') networkFailures += 1;
      if (outageStart === null) {
        outageStart = sample.ts;
        outageDurationMs = 0;
        outageChecks = 0;
        outageError = null;
      }
      outageChecks += 1;
      outageDurationMs += clippedMs;
      outageEnd = sample.ts + sample.intervalMs;
      if (sample.error) outageError = sample.error;
    } else {
      networkUnknown += 1;
      if (previousNetwork === 'down') flushIncident();
    }
    if (sample.network !== 'down') flushIncident();
    previousNetwork = sample.network;

    if (!segment || segment.intervalSeconds !== sample.intervalSeconds) {
      if (segment) intervalSegments.push(segment);
      segment = {
        intervalSeconds: sample.intervalSeconds,
        from: sample.checkedAt.toISOString(),
        to: sample.checkedAt.toISOString(),
        checks: 1,
      };
    } else {
      segment.to = sample.checkedAt.toISOString();
      segment.checks += 1;
    }

    const next = samples[index + 1];
    if (next) {
      const actualGapMs = next.ts - sample.ts;
      const expectedMs = Math.max(sample.intervalMs, next.intervalMs);
      if (actualGapMs > expectedMs * 1.5) {
        const missingMs = actualGapMs - expectedMs;
        const start = new Date(sample.ts + expectedMs);
        const end = new Date(next.ts);
        gaps.push({
          start: start.toISOString(),
          end: end.toISOString(),
          durationMs: missingMs,
          missingChecks: Math.max(1, Math.round(missingMs / expectedMs)),
        });
        unknownMs += missingMs;
        currentStreakMs = 0;
        flushIncident();
      }
    }
  }
  if (segment) intervalSegments.push(segment);
  flushIncident();

  if (samples.length > 0) {
    const last = samples[samples.length - 1];
    if (last) {
      const actualGapMs = toMs - last.ts;
      const expectedMs = last.intervalMs;
      if (actualGapMs > expectedMs * 1.5) {
        const missingMs = actualGapMs - expectedMs;
        gaps.push({
          start: new Date(last.ts + expectedMs).toISOString(),
          end: new Date(toMs).toISOString(),
          durationMs: missingMs,
          missingChecks: Math.max(1, Math.round(missingMs / expectedMs)),
        });
        unknownMs += missingMs;
      }
    }
  }

  const activeNetworkChecks = networkOk + networkDown;
  const networkUptimePercent =
    activeNetworkChecks > 0 ? pct((networkOk / activeNetworkChecks) * 100) : null;
  const measuredTotal = serverUpMs + unknownMs;
  const serverUptimePercent = measuredTotal > 0 ? pct((serverUpMs / measuredTotal) * 100) : null;
  const missingChecks = gaps.reduce((sum, gap) => sum + gap.missingChecks, 0);

  return {
    period: { from: from.toISOString(), to: to.toISOString() },
    counts: {
      recordedChecks,
      missingChecks,
      networkOk,
      networkDown,
      networkUnknown,
      networkFailures,
    },
    uptime: {
      serverUptimePercent,
      serverUpMs: Math.round(serverUpMs),
      serverUnknownMs: Math.round(unknownMs),
      networkUptimePercent,
      networkDowntimePercent:
        networkUptimePercent === null ? null : pct(100 - networkUptimePercent),
      longestContinuousServerMs: Math.round(longestContinuousServerMs),
    },
    network: {
      averageResponseTimeMs:
        latencies.length > 0 ? round(latencySum / latencies.length) : null,
      minResponseTimeMs: minLatency,
      maxResponseTimeMs: maxLatency,
      p95ResponseTimeMs: percentile(latencies, 0.95),
      longestOutageMs: Math.round(longestOutageMs),
      longestOutageChecks,
    },
    gaps,
    incidents: incidents.slice(-100).reverse(),
    intervalSegments,
  };
}

function chooseBucketSeconds(rangeMs: number): number {
  if (rangeMs <= 2 * 60 * 60 * 1000) return 60;
  if (rangeMs <= 24 * 60 * 60 * 1000) return 300;
  if (rangeMs <= 7 * 24 * 60 * 60 * 1000) return 1_800;
  if (rangeMs <= 30 * 24 * 60 * 60 * 1000) return 3_600;
  if (rangeMs <= 90 * 24 * 60 * 60 * 1000) return 10_800;
  if (rangeMs <= 366 * 24 * 60 * 60 * 1000) return 21_600;
  return 43_200;
}

interface TimelineBucket {
  startMs: number;
  upMs: number;
  unknownMs: number;
  ok: number;
  down: number;
  recorded: number;
  missing: number;
  latencyTotal: number;
  latencyCount: number;
}

function addDurationToBuckets(
  buckets: Map<number, TimelineBucket>,
  startMs: number,
  endMs: number,
  bucketMs: number,
  kind: 'up' | 'unknown',
): void {
  let cursor = Math.max(0, startMs);
  while (cursor < endMs) {
    const bucketStart = Math.floor(cursor / bucketMs) * bucketMs;
    const nextBoundary = bucketStart + bucketMs;
    const sliceEnd = Math.min(endMs, nextBoundary);
    const duration = Math.max(0, sliceEnd - cursor);
    let bucket = buckets.get(bucketStart);
    if (!bucket) {
      bucket = {
        startMs: bucketStart,
        upMs: 0,
        unknownMs: 0,
        ok: 0,
        down: 0,
        recorded: 0,
        missing: 0,
        latencyTotal: 0,
        latencyCount: 0,
      };
      buckets.set(bucketStart, bucket);
    }
    if (kind === 'up') bucket.upMs += duration;
    else bucket.unknownMs += duration;
    cursor = sliceEnd;
  }
}

export function buildUptimeTimeline(
  rows: UptimeCheckRow[],
  from: Date,
  to: Date,
): UptimeTimelineResponse {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const rangeMs = Math.max(1, toMs - fromMs);
  const bucketSeconds = chooseBucketSeconds(rangeMs);
  const bucketMs = bucketSeconds * 1000;
  const samples = toSamples(rows).filter((sample) => sample.ts >= fromMs && sample.ts <= toMs);
  const buckets = new Map<number, TimelineBucket>();

  const ensureBucket = (startMs: number): TimelineBucket => {
    const bucketStart = Math.floor(startMs / bucketMs) * bucketMs;
    let bucket = buckets.get(bucketStart);
    if (!bucket) {
      bucket = {
        startMs: bucketStart,
        upMs: 0,
        unknownMs: 0,
        ok: 0,
        down: 0,
        recorded: 0,
        missing: 0,
        latencyTotal: 0,
        latencyCount: 0,
      };
      buckets.set(bucketStart, bucket);
    }
    return bucket;
  };

  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index];
    if (!sample) continue;
    const bucket = ensureBucket(sample.ts);
    bucket.recorded += 1;
    if (sample.network === 'ok') {
      bucket.ok += 1;
      if (sample.responseTimeMs !== null) {
        bucket.latencyTotal += sample.responseTimeMs;
        bucket.latencyCount += 1;
      }
    } else if (sample.network === 'down') {
      bucket.down += 1;
    }
    addDurationToBuckets(
      buckets,
      Math.max(sample.ts, fromMs),
      Math.min(sample.ts + sample.intervalMs, toMs),
      bucketMs,
      'up',
    );

    const next = samples[index + 1];
    if (next) {
      const actualGapMs = next.ts - sample.ts;
      const expectedMs = Math.max(sample.intervalMs, next.intervalMs);
      if (actualGapMs > expectedMs * 1.5) {
        const missingMs = actualGapMs - expectedMs;
        const gapStart = sample.ts + expectedMs;
        addDurationToBuckets(buckets, gapStart, next.ts, bucketMs, 'unknown');
        const gapStartBucket = ensureBucket(gapStart);
        gapStartBucket.missing += Math.max(1, Math.round(missingMs / expectedMs));
      }
    }
  }

  if (samples.length > 0) {
    const last = samples[samples.length - 1];
    if (last) {
      const actualGapMs = toMs - last.ts;
      const expectedMs = last.intervalMs;
      if (actualGapMs > expectedMs * 1.5) {
        const missingMs = actualGapMs - expectedMs;
        const gapStart = last.ts + expectedMs;
        addDurationToBuckets(buckets, gapStart, toMs, bucketMs, 'unknown');
        const bucket = ensureBucket(gapStart);
        bucket.missing += Math.max(1, Math.round(missingMs / expectedMs));
      }
    }
  }

  const points: UptimeTimelinePoint[] = [...buckets.values()]
    .sort((a, b) => a.startMs - b.startMs)
    .map((bucket) => {
      const totalCoverage = bucket.upMs + bucket.unknownMs;
      return {
        timestamp: new Date(bucket.startMs).toISOString(),
        serverUptimePercent:
          totalCoverage > 0 ? pct((bucket.upMs / totalCoverage) * 100) : null,
        networkUptimePercent:
          bucket.ok + bucket.down > 0
            ? pct((bucket.ok / (bucket.ok + bucket.down)) * 100)
            : null,
        latencyMs:
          bucket.latencyCount > 0
            ? round(bucket.latencyTotal / bucket.latencyCount)
            : null,
        recordedChecks: bucket.recorded,
        missingChecks: bucket.missing,
      };
    });

  return {
    from: from.toISOString(),
    to: to.toISOString(),
    bucketSeconds,
    points,
  };
}
