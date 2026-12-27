import {
  copyFile,
  mkdir,
  open,
  readdir,
  rm,
  stat,
  truncate,
  unlink,
  appendFile,
} from 'node:fs/promises';
import { openSync, closeSync, existsSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { LogEntry, ManagerSettings } from '@server-manager/shared';
import { config } from '../../config.js';
import { redactSecrets } from '../../lib/crypto.js';
import { events } from '../../lib/events.js';
import { logger } from '../../lib/logger.js';
import { appendLogEvents, type PendingLogEvent } from './log-files.js';

const MAX_LINE_LENGTH = 16_384;
const FLUSH_INTERVAL_MS = 450;
const TAIL_INTERVAL_MS = 300;
const PARTIAL_FLUSH_MS = 1_500;
const ROTATION_CHECK_INTERVAL_MS = 15_000;

interface StreamTail {
  stream: 'stdout' | 'stderr';
  filePath: string;
  offset: number;
  buffer: string;
  decoder: StringDecoder;
  lastDataAt: number;
  lastRotationCheck: number;
  handle?: Awaited<ReturnType<typeof open>>;
}

interface SessionTailer {
  projectId: string;
  sessionId: string;
  sessionUuid: string;
  runnerId: string | null;
  runnerLabel: string | null;
  streams: StreamTail[];
  timer: NodeJS.Timeout;
  polling: boolean;
  stopped: boolean;
  pollPromise: Promise<void> | null;
}

type PendingLog = PendingLogEvent;

const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

function normalizeCarriageReturns(line: string): string {
  const trimmedCr = line.replace(/\r+$/, '');
  if (!trimmedCr.includes('\r')) return trimmedCr;
  const segments = trimmedCr.split('\r');
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const candidate = segments[index];
    if (candidate && candidate.trim().length > 0) return candidate;
  }
  return segments[segments.length - 1] ?? '';
}

export function cleanLogLine(line: string, secrets: Iterable<string> = []): string {
  const withoutAnsi = normalizeCarriageReturns(line.replace(ANSI_PATTERN, ''));
  const redacted = redactSecrets(withoutAnsi, secrets);
  return redacted.length > MAX_LINE_LENGTH
    ? `${redacted.slice(0, MAX_LINE_LENGTH)}… [line truncated]`
    : redacted;
}

export class LogManager {
  private tails = new Map<string, SessionTailer>();
  private secrets = new Map<string, Set<string>>();
  private pending: PendingLog[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing = false;
  private settings: ManagerSettings;
  private nextSeq = Date.now() * 1000;

  constructor(settings: ManagerSettings) {
    this.settings = settings;
  }

  private allocateId(): number {
    this.nextSeq += 1;
    return this.nextSeq;
  }

  configureProject(projectId: string, environmentVariables: Record<string, string>): void {
    this.secrets.set(projectId, new Set(Object.values(environmentVariables)));
  }

  removeProject(projectId: string): void {
    this.secrets.delete(projectId);
  }

  updateSettings(settings: ManagerSettings): void {
    this.settings = settings;
  }

  sessionDir(projectId: string): string {
    return path.join(config.logDir, projectId);
  }

  sessionFile(projectId: string, sessionUuid: string, stream: 'stdout' | 'stderr' | 'system'): string {
    return path.join(this.sessionDir(projectId), `${sessionUuid}.${stream}.log`);
  }

  async prepareSession(projectId: string, sessionUuid: string): Promise<{
    stdoutPath: string;
    stderrPath: string;
    stdoutFd: number;
    stderrFd: number;
  }> {
    await mkdir(this.sessionDir(projectId), { recursive: true, mode: 0o750 });
    const stdoutPath = this.sessionFile(projectId, sessionUuid, 'stdout');
    const stderrPath = this.sessionFile(projectId, sessionUuid, 'stderr');
    const stdoutFd = openSync(stdoutPath, 'a', 0o640);
    const stderrFd = openSync(stderrPath, 'a', 0o640);
    return { stdoutPath, stderrPath, stdoutFd, stderrFd };
  }

  closeDescriptors(fds: number[]): void {
    for (const fd of fds) {
      try {
        closeSync(fd);
      } catch {
        // The child owns a duplicate now; nothing to do.
      }
    }
  }

  async startTailing(input: {
    projectId: string;
    sessionId: string;
    sessionUuid: string;
    runnerId?: string | null;
    runnerLabel?: string | null;
    from: 'start' | 'end';
    /** Used after daemon recovery to avoid replaying an entire old file. */
    existingStdoutBytes?: number;
    existingStderrBytes?: number;
  }): Promise<void> {
    await this.stopTailing(input.sessionId);
    if (input.runnerId) {
      for (const [existingSessionId, existingTailer] of this.tails.entries()) {
        if (
          existingTailer.projectId === input.projectId &&
          existingTailer.runnerId === input.runnerId
        ) {
          await this.stopTailing(existingSessionId);
        }
      }
    }

    const now = Date.now();
    const streams: StreamTail[] = [];
    for (const stream of ['stdout', 'stderr'] as const) {
      const filePath = this.sessionFile(input.projectId, input.sessionUuid, stream);
      await mkdir(path.dirname(filePath), { recursive: true, mode: 0o750 });
      const file = await open(filePath, 'a');
      await file.close();
      let offset = 0;
      if (input.from === 'end') {
        offset =
          stream === 'stdout'
            ? (input.existingStdoutBytes ?? (await stat(filePath)).size)
            : (input.existingStderrBytes ?? (await stat(filePath)).size);
      }
      streams.push({
        stream,
        filePath,
        offset,
        buffer: '',
        decoder: new StringDecoder('utf8'),
        lastDataAt: now,
        lastRotationCheck: now,
      });
    }

    const tailer: SessionTailer = {
      projectId: input.projectId,
      sessionId: input.sessionId,
      sessionUuid: input.sessionUuid,
      runnerId: input.runnerId ?? null,
      runnerLabel: input.runnerLabel ?? null,
      streams,
      timer: setInterval(() => {
        void this.pollTailer(tailer);
      }, TAIL_INTERVAL_MS),
      polling: false,
      stopped: false,
      pollPromise: null,
    };
    tailer.timer.unref();
    this.tails.set(input.sessionId, tailer);
    await this.pollTailer(tailer);
  }

  async stopTailing(sessionId: string): Promise<void> {
    const tailer = this.tails.get(sessionId);
    if (!tailer) return;
    tailer.stopped = true;
    clearInterval(tailer.timer);
    this.tails.delete(sessionId);
    if (tailer.pollPromise) {
      await tailer.pollPromise.catch(() => undefined);
    }
    await this.pollTailerOnce(tailer);
    await this.flushTailer(tailer);
    await this.flushPending();
  }

  private async pollTailer(tailer: SessionTailer): Promise<void> {
    if (tailer.polling || tailer.stopped) return;
    tailer.polling = true;
    const promise = this.pollTailerOnce(tailer);
    tailer.pollPromise = promise;
    try {
      await promise;
    } finally {
      tailer.pollPromise = null;
      tailer.polling = false;
    }
  }

  private async pollTailerOnce(tailer: SessionTailer): Promise<void> {
    for (const stream of tailer.streams) {
      try {
        const now = Date.now();
        if (!stream.handle) stream.handle = await open(stream.filePath, 'r');
        let info = await stat(stream.filePath);
        if (info.size < stream.offset) {
          // Truncated outside Server-manager (e.g. logrotate copytruncate).
          stream.offset = 0;
          stream.buffer = '';
          stream.decoder = new StringDecoder('utf8');
        }

        if (info.size > stream.offset) {
          const length = Math.min(info.size - stream.offset, 512 * 1024);
          const chunk = Buffer.allocUnsafe(length);
          const { bytesRead } = await stream.handle.read(chunk, 0, length, stream.offset);
          if (bytesRead > 0) {
            stream.offset += bytesRead;
            stream.lastDataAt = now;
            const decoded = stream.decoder.write(chunk.subarray(0, bytesRead));
            if (decoded) this.consumeChunk(tailer, stream, decoded);
          }
        } else if (stream.buffer && now - stream.lastDataAt >= PARTIAL_FLUSH_MS) {
          this.emitLine(tailer, stream.stream, stream.buffer);
          stream.buffer = '';
        }

        if (now - stream.lastRotationCheck >= ROTATION_CHECK_INTERVAL_MS) {
          stream.lastRotationCheck = now;
          info = await stat(stream.filePath);
          if (
            info.size >= this.settings.logMaxFileBytes &&
            stream.offset >= info.size
          ) {
            await stream.handle.close().catch(() => undefined);
            stream.handle = undefined;
            if (await this.maybeRotate(stream.filePath)) {
              stream.offset = 0;
              stream.buffer = '';
              stream.decoder = new StringDecoder('utf8');
            }
          }
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') {
          logger.debug(
            { err: error, projectId: tailer.projectId, sessionId: tailer.sessionId },
            'log tail read failed',
          );
        }
        await stream.handle?.close().catch(() => undefined);
        stream.handle = undefined;
      }
    }
  }

  private consumeChunk(tailer: SessionTailer, stream: StreamTail, chunk: string): void {
    const text = stream.buffer + chunk;
    const lines = text.split('\n');
    stream.buffer = lines.pop() ?? '';
    for (const line of lines) {
      const normalized = normalizeCarriageReturns(line);
      if (normalized.trim().length === 0) continue;
      this.emitLine(tailer, stream.stream, normalized);
    }
    if (stream.buffer.length > 64 * 1024) {
      this.emitLine(tailer, stream.stream, `${stream.buffer.slice(0, MAX_LINE_LENGTH)}… [line truncated]`);
      stream.buffer = '';
    }
  }

  private emitLine(
    tailer: SessionTailer,
    type: 'stdout' | 'stderr',
    line: string,
  ): void {
    const message = cleanLogLine(line, this.secrets.get(tailer.projectId) ?? []);
    if (!message || message.trim().length === 0) return;
    const id = this.allocateId();
    const timestamp = new Date();
    const entry: LogEntry = {
      id,
      projectId: tailer.projectId,
      sessionId: tailer.sessionId,
      runnerId: tailer.runnerId,
      runnerLabel: tailer.runnerLabel,
      type,
      message,
      timestamp: timestamp.toISOString(),
    };
    this.pending.push({
      id,
      projectId: tailer.projectId,
      sessionId: tailer.sessionId,
      sessionUuid: tailer.sessionUuid,
      runnerId: tailer.runnerId,
      runnerLabel: tailer.runnerLabel,
      type,
      message,
      timestamp,
    });
    if (this.pending.length > 10_000) this.pending.splice(0, this.pending.length - 10_000);
    events.emit('log', entry);
    this.ensureFlushTimer();
  }

  recordOutput(
    projectId: string,
    type: 'stdout' | 'stderr',
    message: string,
    runner?: { id?: string | null; label?: string | null },
    sessionId: string | null = null,
  ): void {
    const clean = cleanLogLine(message, this.secrets.get(projectId) ?? []);
    if (!clean || clean.trim().length === 0) return;
    const id = this.allocateId();
    const timestamp = new Date();
    const tailer = sessionId ? this.tails.get(sessionId) : undefined;
    const runnerId = runner?.id ?? tailer?.runnerId ?? null;
    const runnerLabel = runner?.label ?? tailer?.runnerLabel ?? null;
    const entry: LogEntry = {
      id,
      projectId,
      sessionId,
      runnerId,
      runnerLabel,
      type,
      message: clean,
      timestamp: timestamp.toISOString(),
    };
    this.pending.push({
      id,
      projectId,
      sessionId,
      sessionUuid: tailer?.sessionUuid ?? null,
      runnerId,
      runnerLabel,
      type,
      message: clean,
      timestamp,
    });
    if (this.pending.length > 10_000) this.pending.splice(0, this.pending.length - 10_000);
    events.emit('log', entry);
    this.ensureFlushTimer();
  }

  async recordSystem(
    projectId: string,
    sessionId: string | null,
    message: string,
    runner?: { id?: string | null; label?: string | null },
  ): Promise<void> {
    const clean = cleanLogLine(message, this.secrets.get(projectId) ?? []);
    if (!clean || clean.trim().length === 0) return;
    const id = this.allocateId();
    const timestamp = new Date();
    const tailer = sessionId ? this.tails.get(sessionId) : undefined;
    const runnerId = runner?.id ?? tailer?.runnerId ?? null;
    const runnerLabel = runner?.label ?? tailer?.runnerLabel ?? null;
    const entry: LogEntry = {
      id,
      projectId,
      sessionId,
      runnerId,
      runnerLabel,
      type: 'system',
      message: clean,
      timestamp: timestamp.toISOString(),
    };
    this.pending.push({
      id,
      projectId,
      sessionId,
      sessionUuid: tailer?.sessionUuid ?? null,
      runnerId,
      runnerLabel,
      type: 'system',
      message: clean,
      timestamp,
    });
    if (this.pending.length > 10_000) this.pending.splice(0, this.pending.length - 10_000);
    events.emit('log', entry);
    this.ensureFlushTimer();
    if (tailer) {
      await appendFile(
        this.sessionFile(projectId, tailer.sessionUuid, 'system'),
        `[${timestamp.toISOString()}] ${clean}\n`,
        { mode: 0o640 },
      ).catch(() => undefined);
    }
  }

  private ensureFlushTimer(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushPending();
    }, FLUSH_INTERVAL_MS);
    this.flushTimer.unref();
  }

  async flushPending(): Promise<void> {
    if (this.flushing || this.pending.length === 0) return;
    this.flushing = true;
    try {
      while (this.pending.length > 0) {
        const batch = this.pending.splice(0, 250);
        await appendLogEvents(batch);
      }
    } catch (error) {
      logger.error({ err: error }, 'failed to persist project logs');
    } finally {
      this.flushing = false;
      if (this.pending.length > 0) this.ensureFlushTimer();
    }
  }

  private async flushTailer(tailer: SessionTailer): Promise<void> {
    for (const stream of tailer.streams) {
      const trailing = stream.decoder.end();
      if (trailing) this.consumeChunk(tailer, stream, trailing);
      if (stream.buffer.trim()) this.emitLine(tailer, stream.stream, stream.buffer);
      stream.buffer = '';
      await stream.handle?.close().catch(() => undefined);
      stream.handle = undefined;
    }
    await this.flushPending();
  }

  private async maybeRotate(filePath: string): Promise<boolean> {
    try {
      const info = await stat(filePath);
      if (info.size < this.settings.logMaxFileBytes) return false;
      const maxFiles = this.settings.logMaxFiles;
      for (let index = maxFiles; index >= 1; index -= 1) {
        const source = index === 1 ? filePath : `${filePath}.${index - 1}`;
        const destination = `${filePath}.${index}`;
        if (index === maxFiles) await unlink(destination).catch(() => undefined);
        if (existsSync(source)) {
          await copyFile(source, destination);
        }
      }
      await truncate(filePath, 0);
      await this.flushPending();
      logger.info({ filePath, size: info.size }, 'rotated application log');
      return true;
    } catch (error) {
      logger.warn({ err: error, filePath }, 'failed to rotate application log');
      return false;
    }
  }

  async cleanup(retentionDays = this.settings.logRetentionDays): Promise<void> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const projects = await readdir(config.logDir, { withFileTypes: true }).catch(() => []);
    for (const project of projects) {
      if (!project.isDirectory()) continue;
      const dir = path.join(config.logDir, project.name);
      const files = await readdir(dir).catch(() => []);
      for (const file of files) {
        const filePath = path.join(dir, file);
        try {
          const info = await stat(filePath);
          if (info.mtime < cutoff) await rm(filePath, { force: true });
        } catch {
          // File may be locked or already removed.
        }
      }
    }
    logger.info({ retentionDays }, 'log retention cleanup complete');
  }

  async removeProjectLogs(projectId: string): Promise<void> {
    for (const [sessionId, tailer] of this.tails.entries()) {
      if (tailer.projectId === projectId) {
        await this.stopTailing(sessionId);
      }
    }
    this.pending = this.pending.filter((item) => item.projectId !== projectId);
    await rm(this.sessionDir(projectId), { recursive: true, force: true });
    this.secrets.delete(projectId);
  }
}
