import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { UfwBridgeRequest, UfwStatusData } from '@server-manager/shared';
import {
  BridgeValidationError,
  buildAddRuleArgs,
  buildDefaultsCommands,
  parseUfwStatus,
} from './parser.js';

const UFW_CANDIDATES = ['/usr/sbin/ufw', '/sbin/ufw', 'ufw'];
const COMMAND_TIMEOUT_MS = 15_000;

export class UfwCommandError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code = 'ufw_command_failed', statusCode = 500) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function resolveUfwBinary(): string {
  for (const candidate of UFW_CANDIDATES) {
    if (candidate === 'ufw' || existsSync(candidate)) return candidate;
  }
  return 'ufw';
}

function runUfw(args: string[]): Promise<{ stdout: string; stderr: string }> {
  const binary = resolveUfwBinary();
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: '/usr/sbin:/sbin:/usr/bin:/bin',
        LANG: 'C.UTF-8',
        LC_ALL: 'C.UTF-8',
      },
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new UfwCommandError(`ufw ${args[0] ?? ''} timed out`, 'ufw_timeout', 504));
    }, COMMAND_TIMEOUT_MS);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        reject(new UfwCommandError('ufw binary not found on this system', 'ufw_not_installed', 501));
        return;
      }
      reject(new UfwCommandError(err.message, 'ufw_spawn_failed', 500));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const msg = (stderr || stdout || `ufw exited with code ${code ?? 'unknown'}`).trim();
        reject(new UfwCommandError(msg, 'ufw_command_failed', 400));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

export class UfwRunner {
  private queue: Promise<unknown> = Promise.resolve();

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async readStatus(): Promise<UfwStatusData> {
    try {
      const [verbose, numbered, appList] = await Promise.all([
        runUfw(['status', 'verbose']),
        runUfw(['status', 'numbered']),
        runUfw(['app', 'list']).catch(() => ({ stdout: '', stderr: '' })),
      ]);
      return parseUfwStatus(verbose.stdout, numbered.stdout, appList.stdout);
    } catch (err) {
      if (err instanceof UfwCommandError && err.code === 'ufw_not_installed') {
        return {
          installed: false,
          active: false,
          defaultIncoming: null,
          defaultOutgoing: null,
          defaultRouted: null,
          logging: null,
          rules: [],
          appProfiles: [],
          rawStatus: '',
        };
      }
      throw err;
    }
  }

  execute(request: UfwBridgeRequest): Promise<UfwStatusData> {
    return this.serialize(async () => {
      switch (request.action) {
        case 'status':
          return this.readStatus();
        case 'enable':
          await runUfw(['--force', 'enable']);
          return this.readStatus();
        case 'disable':
          await runUfw(['disable']);
          return this.readStatus();
        case 'reload':
          await runUfw(['reload']);
          return this.readStatus();
        case 'reset':
          await runUfw(['--force', 'reset']);
          return this.readStatus();
        case 'set_defaults': {
          const commands = buildDefaultsCommands(request.payload);
          for (const args of commands) {
            await runUfw(args);
          }
          return this.readStatus();
        }
        case 'add_rule': {
          const args = buildAddRuleArgs(request.payload);
          await runUfw(args);
          return this.readStatus();
        }
        case 'delete_rule': {
          const num = request.payload.number;
          if (!Number.isInteger(num) || num < 1) {
            throw new BridgeValidationError('Rule number must be a positive integer');
          }
          await runUfw(['--force', 'delete', String(num)]);
          return this.readStatus();
        }
      }
    });
  }
}
