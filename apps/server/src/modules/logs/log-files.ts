import { appendFile, mkdir, readdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { LogEntry, LogType } from '@server-manager/shared';
import { config } from '../../config.js';
import { logger } from '../../lib/logger.js';

const EVENT_SUFFIX = '.events.jsonl';
const MAX_EVENT_FILE_BYTES = 8 * 1024 * 1024;
const MAX_EVENT_ARCHIVES = 3;
const MAX_HISTORY_EVENTS = 50_000;
const MAX_EXPORT_EVENTS = 20_000;

const LOG_TYPES: readonly LogType[] = ['stdout', 'stderr', 'system'];

interface StoredEvent {
  id?: number;
  projectId: string;
  sessionId: string | null;
  runnerId: string | null;
  runnerLabel: string | null;
  type: LogType;
  message: string;
  timestamp: string;
  file: string;
  line: number;
}

interface LogCursor {
  t: string;
  f: string;
  l: number;
  s?: number;
}

export interface PendingLogEvent {
  id?: number;
  projectId: string;
  sessionId: string | null;
  sessionUuid: string | null;
  runnerId?: string | null;
  runnerLabel?: string | null;
  type: LogType;
  message: string;
  timestamp: Date;
}

export interface LogQuery {
  limit: number;
  before?: string;
  types?: LogType[];
  runnerId?: string;
  search?: string;
}

export function projectEventsFile(projectId: string, sessionUuid?: string | null): string {
  const name = sessionUuid ? `${sessionUuid}${EVENT_SUFFIX}` : `project${EVENT_SUFFIX}`;
  return path.join(config.logDir, projectId, name);
}

async function rotateEventFile(file: string): Promise<void> {
  try {
    const info = await stat(file);
    if (info.size < MAX_EVENT_FILE_BYTES) return;
    await unlink(`${file}.${MAX_EVENT_ARCHIVES}`).catch(() => undefined);
    for (let index = MAX_EVENT_ARCHIVES - 1; index >= 1; index -= 1) {
      await rename(`${file}.${index}`, `${file}.${index + 1}`).catch(() => undefined);
    }
    await rename(file, `${file}.1`).catch(() => undefined);
  } catch {
    // The file does not exist yet or is locked; the append below handles it.
  }
}

/** Append structured events used by the log history UI. */
export async function appendLogEvents(events: PendingLogEvent[]): Promise<void> {
  const groups = new Map<string, string[]>();
  for (const event of events) {
    const file = projectEventsFile(event.projectId, event.sessionUuid);
    const line = JSON.stringify({
      ...(typeof event.id === 'number' ? { id: event.id } : {}),
      sessionId: event.sessionId,
      ...(event.runnerId ? { runnerId: event.runnerId } : {}),
      ...(event.runnerLabel ? { runnerLabel: event.runnerLabel } : {}),
      type: event.type,
      message: event.message,
      timestamp: event.timestamp.toISOString(),
    });
    const lines = groups.get(file);
    if (lines) lines.push(line);
    else groups.set(file, [line]);
  }

  await Promise.all(
    [...groups.entries()].map(async ([file, lines]) => {
      try {
        await mkdir(path.dirname(file), { recursive: true, mode: 0o750 });
        await rotateEventFile(file);
        await appendFile(file, `${lines.join('\n')}\n`, { mode: 0o640 });
      } catch (error) {
        logger.warn({ err: error, file }, 'failed to append project log events');
      }
    }),
  );
}

function isLogType(value: unknown): value is LogType {
  return typeof value === 'string' && LOG_TYPES.includes(value as LogType);
}

function compareEvents(left: StoredEvent, right: StoredEvent): number {
  if (left.timestamp !== right.timestamp) {
    return left.timestamp < right.timestamp ? 1 : -1;
  }
  if (left.id !== undefined && right.id !== undefined && left.id !== right.id) {
    return right.id - left.id;
  }
  if (left.file !== right.file) {
    return left.file < right.file ? 1 : -1;
  }
  return right.line - left.line;
}

function encodeCursor(event: StoredEvent): string {
  const cursor: LogCursor = {
    t: event.timestamp,
    f: event.file,
    l: event.line,
    ...(event.id !== undefined ? { s: event.id } : {}),
  };
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(value: string | undefined): LogCursor | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const cursor = parsed as Record<string, unknown>;
    if (
      typeof cursor.t !== 'string' ||
      typeof cursor.f !== 'string' ||
      typeof cursor.l !== 'number'
    ) {
      return null;
    }
    return {
      t: cursor.t,
      f: cursor.f,
      l: cursor.l,
      ...(typeof cursor.s === 'number' && Number.isFinite(cursor.s) ? { s: cursor.s } : {}),
    };
  } catch {
    return null;
  }
}

function isOlderThanCursor(event: StoredEvent, cursor: LogCursor): boolean {
  if (event.timestamp !== cursor.t) return event.timestamp < cursor.t;
  if (cursor.s !== undefined && event.id !== undefined && event.id !== cursor.s) {
    return event.id < cursor.s;
  }
  if (event.file !== cursor.f) return event.file < cursor.f;
  return event.line < cursor.l;
}

async function readProjectEvents(projectId: string): Promise<StoredEvent[]> {
  const directory = path.join(config.logDir, projectId);
  let rawFiles: string[];
  try {
    rawFiles = (await readdir(directory)).filter((file) => file.includes(EVENT_SUFFIX));
  } catch {
    return [];
  }
  if (rawFiles.length === 0) return [];

  const filesWithMtime = await Promise.all(
    rawFiles.map(async (file) => {
      const info = await stat(path.join(directory, file)).catch(() => null);
      return { file, mtimeMs: info?.mtimeMs ?? 0 };
    }),
  );
  filesWithMtime.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const events: StoredEvent[] = [];
  for (const { file } of filesWithMtime) {
    let content: string;
    try {
      content = await readFile(path.join(directory, file), 'utf8');
    } catch {
      continue;
    }
    const lines = content.split('\n');
    for (let line = 0; line < lines.length; line += 1) {
      const raw = lines[line];
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (
          typeof parsed.message !== 'string' ||
          !isLogType(parsed.type) ||
          typeof parsed.timestamp !== 'string' ||
          Number.isNaN(Date.parse(parsed.timestamp))
        ) {
          continue;
        }
        events.push({
          ...(typeof parsed.id === 'number' && Number.isFinite(parsed.id)
            ? { id: parsed.id }
            : {}),
          projectId,
          sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : null,
          runnerId: typeof parsed.runnerId === 'string' ? parsed.runnerId : null,
          runnerLabel: typeof parsed.runnerLabel === 'string' ? parsed.runnerLabel : null,
          type: parsed.type,
          message: parsed.message,
          timestamp: parsed.timestamp,
          file,
          line,
        });
      } catch {
        // Ignore a partially written trailing line.
      }
    }
    if (events.length >= MAX_HISTORY_EVENTS * 2) break;
  }

  events.sort(compareEvents);
  return events.slice(0, MAX_HISTORY_EVENTS);
}

function matchesQuery(event: StoredEvent, query: LogQuery, cursor: LogCursor | null): boolean {
  if (cursor && !isOlderThanCursor(event, cursor)) return false;
  if (query.types && query.types.length > 0 && !query.types.includes(event.type)) return false;
  if (query.runnerId && event.runnerId !== query.runnerId) return false;
  const needle = query.search?.trim().toLowerCase();
  if (needle && !event.message.toLowerCase().includes(needle)) return false;
  return true;
}

function toLogEntry(event: StoredEvent): LogEntry {
  return {
    ...(event.id !== undefined ? { id: event.id } : {}),
    projectId: event.projectId,
    sessionId: event.sessionId,
    runnerId: event.runnerId,
    runnerLabel: event.runnerLabel,
    type: event.type,
    message: event.message,
    timestamp: event.timestamp,
  };
}

function pageEvents(
  events: StoredEvent[],
  query: LogQuery,
): { events: StoredEvent[]; nextCursor: string | null } {
  const cursor = decodeCursor(query.before);
  const filtered = events.filter((event) => matchesQuery(event, query, cursor));
  const page = filtered.slice(0, query.limit);
  const oldest = page[page.length - 1];
  const nextCursor = filtered.length > page.length && oldest ? encodeCursor(oldest) : null;
  // The API returns each page oldest-first so "load older" can prepend it directly.
  return { events: page.reverse(), nextCursor };
}

export async function queryProjectLogs(
  projectId: string,
  query: LogQuery,
): Promise<{ logs: LogEntry[]; nextCursor: string | null }> {
  const events = await readProjectEvents(projectId);
  const page = pageEvents(events, query);
  return { logs: page.events.map(toLogEntry), nextCursor: page.nextCursor };
}

export async function queryRecentLogs(
  query: LogQuery & { projectId?: string },
): Promise<{ logs: LogEntry[]; nextCursor: string | null }> {
  let projectIds: string[];
  if (query.projectId) {
    projectIds = [query.projectId];
  } else {
    const entries = await readdir(config.logDir, { withFileTypes: true }).catch(() => []);
    projectIds = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  }

  const events: StoredEvent[] = [];
  for (const projectId of projectIds) {
    events.push(...(await readProjectEvents(projectId)));
  }
  events.sort(compareEvents);

  const page = pageEvents(events.slice(0, MAX_HISTORY_EVENTS), query);
  return { logs: page.events.map(toLogEntry), nextCursor: page.nextCursor };
}

export async function exportProjectLogs(
  projectId: string,
  types?: LogType[],
): Promise<LogEntry[]> {
  const events = await readProjectEvents(projectId);
  const filtered = events.filter(
    (event) => !types || types.length === 0 || types.includes(event.type),
  );
  return filtered.slice(0, MAX_EXPORT_EVENTS).reverse().map(toLogEntry);
}
