import { mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../../config.js';
import { safeChildEnv } from '../../lib/child-env.js';
import { AppError, ValidationError, errorMessage } from '../../lib/errors.js';
import { runProcess } from '../../lib/supervisor.js';
import { normalizeBranch, validateProjectDirectory } from '../../lib/paths.js';
import type { GitBranch, GitStatus } from '@server-manager/shared';

export type GitLogFn = (stream: 'stdout' | 'stderr' | 'system', message: string) => void;

const GIT_TIMEOUT = config.gitTimeoutMs;

export function validateRepositoryUrl(input: string): string {
  const value = input.trim();
  if (!value) throw new ValidationError('Git repository URL is required');
  if (value.length > 2048) throw new ValidationError('Git repository URL is too long');
  if (/[\s\0\r\n]/.test(value)) throw new ValidationError('Git repository URL contains whitespace');
  if (value.startsWith('-')) throw new ValidationError('Git repository URL is invalid');

  if (config.allowLocalRepos) {
    if (path.isAbsolute(value)) return value;
    if (value.startsWith('file://')) return value;
  }

  const scpLike = /^[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+:[^\s]+$/.test(value);
  if (scpLike) return value;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ValidationError(
      'Repository URL must be an https://, ssh://, git:// URL or a git@host:path remote',
    );
  }
  if (!['https:', 'http:', 'ssh:', 'git:'].includes(url.protocol)) {
    throw new ValidationError(`Unsupported Git protocol: ${url.protocol.replace(':', '')}`);
  }
  if ((url.protocol === 'http:' || url.protocol === 'https:') && (url.username || url.password)) {
    throw new ValidationError(
      'Do not embed credentials in the repository URL. Use an SSH key or Git credential helper.',
    );
  }
  if (!url.hostname) throw new ValidationError('Repository URL is missing a hostname');
  return value;
}

function gitEnv(): NodeJS.ProcessEnv {
  return safeChildEnv({
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes',
  });
}

function summarizeError(stderr: string, fallback: string): string {
  const cleaned = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-4)
    .join(' ');
  return cleaned || fallback;
}

const GIT_ERROR_LINE_RE =
  /^\s*(?:remote:\s*)?(?:fatal|error|warning|err)\b|permission denied|authentication failed|could not resolve host|repository not found|connection refused|unable to access|failed to push|failed to/i;

function classifyGitStderr(line: string): 'stderr' | 'system' {
  return GIT_ERROR_LINE_RE.test(line) ? 'stderr' : 'system';
}

function lineStreamer(log?: GitLogFn) {
  const buffers: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' };
  return {
    onStdout(chunk: string) {
      const { lines, rest } = splitLines(buffers.stdout + chunk);
      buffers.stdout = rest;
      for (const line of lines) {
        if (line.trim()) log?.('stdout', line);
      }
    },
    onStderr(chunk: string) {
      const { lines, rest } = splitLines(buffers.stderr + chunk);
      buffers.stderr = rest;
      for (const line of lines) {
        if (line.trim()) log?.(classifyGitStderr(line), line);
      }
    },
    flush() {
      if (buffers.stdout.trim()) log?.('stdout', buffers.stdout.trim());
      if (buffers.stderr.trim()) {
        const line = buffers.stderr.trim();
        log?.(classifyGitStderr(line), line);
      }
      buffers.stdout = '';
      buffers.stderr = '';
    },
  };
}

function splitLines(text: string): { lines: string[]; rest: string } {
  const parts = text.split('\n');
  return {
    lines: parts
      .slice(0, -1)
      .map((line) => {
        const trimmed = line.replace(/\r+$/, '');
        if (!trimmed.includes('\r')) return trimmed;
        const segments = trimmed.split('\r');
        return segments.filter((s) => s.trim().length > 0).pop() ?? '';
      }),
    rest: parts.at(-1) ?? '',
  };
}

export class GitManager {
  async run(
    args: string[],
    cwd: string,
    options: { log?: GitLogFn; allowFailure?: boolean; timeoutMs?: number } = {},
  ) {
    const streamer = lineStreamer(options.log);
    try {
      return await runProcess('git', args, {
        cwd,
        env: gitEnv(),
        timeoutMs: options.timeoutMs ?? GIT_TIMEOUT,
        allowFailure: options.allowFailure,
        onStdout: streamer.onStdout,
        onStderr: streamer.onStderr,
        maxOutputBytes: 1024 * 1024,
      });
    } finally {
      streamer.flush();
    }
  }

  async isRepository(directory: string): Promise<boolean> {
    try {
      const info = await stat(directory);
      if (!info.isDirectory()) return false;
      const result = await this.run(['rev-parse', '--is-inside-work-tree'], directory, {
        allowFailure: true,
        timeoutMs: 15_000,
      });
      return result.code === 0 && result.stdout.trim() === 'true';
    } catch {
      return false;
    }
  }

  async assertOriginMatches(directory: string, repositoryUrl: string): Promise<void> {
    const result = await this.run(['remote', 'get-url', 'origin'], directory, {
      allowFailure: true,
      timeoutMs: 15_000,
    });
    if (result.code !== 0) {
      throw new AppError(
        `Directory already exists but has no Git origin: ${directory}`,
        { statusCode: 409, code: 'git_origin_missing' },
      );
    }
    const actual = normalizeRemote(result.stdout.trim());
    const expected = normalizeRemote(repositoryUrl);
    if (actual !== expected) {
      throw new AppError(
        `This directory is already a Git repository with a different origin (${actual}). Server-manager will not overwrite it.`,
        { statusCode: 409, code: 'git_origin_mismatch' },
      );
    }
  }

  async clone(input: {
    repositoryUrl: string;
    branch: string;
    installDirectory: string;
    log?: GitLogFn;
  }): Promise<void> {
    const directory = await validateProjectDirectory(input.installDirectory);
    const branch = normalizeBranch(input.branch);
    const repoUrl = validateRepositoryUrl(input.repositoryUrl);
    const parent = path.dirname(directory);

    const existing = await stat(directory).catch(() => null);
    if (existing) {
      if (!existing.isDirectory()) {
        throw new AppError(`Install path exists and is not a directory: ${directory}`, {
          statusCode: 409,
          code: 'path_not_directory',
        });
      }
      if (await this.isRepository(directory)) {
        await this.assertOriginMatches(directory, repoUrl);
        return;
      }
      const files = await readdir(directory);
      if (files.length > 0) {
        throw new AppError(
          `Install directory is not empty and is not a Git repository: ${directory}. Server-manager will not overwrite existing files.`,
          { statusCode: 409, code: 'directory_not_empty' },
        );
      }
    } else {
      await mkdir(parent, { recursive: true, mode: 0o750 });
    }

    input.log?.('system', `Cloning ${repoUrl} (branch ${branch}) into ${directory}…`);
    try {
      await this.run(
        ['clone', '--branch', branch, '--origin', 'origin', '--', repoUrl, directory],
        parent,
        { log: input.log, timeoutMs: Math.max(GIT_TIMEOUT, 600_000) },
      );
    } catch (error) {
      throw new AppError(`Git clone failed: ${errorMessage(error)}`, {
        statusCode: 500,
        code: 'git_clone_failed',
      });
    }
  }

  async fetch(directory: string, log?: GitLogFn): Promise<void> {
    await this.run(['fetch', '--prune', 'origin'], directory, { log, timeoutMs: 300_000 });
  }

  async currentCommit(directory: string): Promise<{ hash: string; message: string; branch: string }> {
    const [hashResult, messageResult, branchResult] = await Promise.all([
      this.run(['rev-parse', 'HEAD'], directory, { timeoutMs: 15_000 }),
      this.run(['log', '-1', '--pretty=%s'], directory, { timeoutMs: 15_000 }),
      this.run(['rev-parse', '--abbrev-ref', 'HEAD'], directory, { timeoutMs: 15_000 }),
    ]);
    return {
      hash: hashResult.stdout.trim(),
      message: messageResult.stdout.trim(),
      branch: branchResult.stdout.trim(),
    };
  }

  async hasRemoteBranch(directory: string, branch: string): Promise<boolean> {
    const result = await this.run(
      ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`],
      directory,
      { allowFailure: true, timeoutMs: 15_000 },
    );
    return result.code === 0;
  }

  async checkoutBranch(directory: string, branch: string, log?: GitLogFn): Promise<void> {
    normalizeBranch(branch);
    const local = await this.run(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], directory, {
      allowFailure: true,
      timeoutMs: 15_000,
    });
    if (local.code === 0) {
      await this.run(['checkout', branch], directory, { log, timeoutMs: 60_000 });
      return;
    }
    const remote = await this.hasRemoteBranch(directory, branch);
    if (!remote) {
      throw new AppError(`Branch ${branch} does not exist on origin`, {
        statusCode: 409,
        code: 'branch_not_found',
      });
    }
    await this.run(['checkout', '-b', branch, '--track', `origin/${branch}`], directory, {
      log,
      timeoutMs: 60_000,
    });
  }

  async status(directory: string, branch: string): Promise<GitStatus> {
    if (!(await this.isRepository(directory))) {
      return {
        isRepo: false,
        branch: null,
        commitHash: null,
        commitMessage: null,
        ahead: 0,
        behind: 0,
        dirty: false,
        files: [],
      };
    }
    try {
      const [statusResult, commit, counts] = await Promise.all([
        this.run(['status', '--porcelain=v1'], directory, { timeoutMs: 20_000 }),
        this.currentCommit(directory),
        this.run(['rev-list', '--left-right', '--count', `HEAD...origin/${branch}`], directory, {
          allowFailure: true,
          timeoutMs: 15_000,
        }),
      ]);
      const files = statusResult.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 200);
      let ahead = 0;
      let behind = 0;
      if (counts.code === 0) {
        const [a, b] = counts.stdout.trim().split(/\s+/);
        ahead = Number(a ?? 0);
        behind = Number(b ?? 0);
      }
      return {
        isRepo: true,
        branch: commit.branch === 'HEAD' ? branch : commit.branch,
        commitHash: commit.hash,
        commitMessage: commit.message,
        ahead,
        behind,
        dirty: files.length > 0,
        files,
      };
    } catch (error) {
      return {
        isRepo: true,
        branch,
        commitHash: null,
        commitMessage: null,
        ahead: 0,
        behind: 0,
        dirty: false,
        files: [],
        error: errorMessage(error),
      };
    }
  }

  async deployCheckout(input: {
    directory: string;
    branch: string;
    commitHash?: string;
    force?: boolean;
    log?: GitLogFn;
  }): Promise<{ hash: string; message: string }> {
    const branch = normalizeBranch(input.branch);
    const dirty = await this.run(['status', '--porcelain=v1'], input.directory, {
      timeoutMs: 20_000,
    });
    if (dirty.stdout.trim() && !input.force) {
      throw new AppError(
        'The working tree has local changes. Deploying would overwrite them. Review the changes or explicitly choose “force” to discard tracked changes.',
        { statusCode: 409, code: 'git_dirty_worktree', details: { files: dirty.stdout.split('\n').filter(Boolean).slice(0, 50) } },
      );
    }

    await this.fetch(input.directory, input.log);

    if (input.commitHash) {
      const commit = input.commitHash.trim();
      if (!/^[0-9a-f]{7,40}$/i.test(commit)) {
        throw new ValidationError('Commit hash must be 7–40 hexadecimal characters');
      }
      const check = await this.run(['rev-parse', '--verify', `${commit}^{commit}`], input.directory, {
        allowFailure: true,
        timeoutMs: 15_000,
      });
      if (check.code !== 0) {
        throw new AppError(`Commit ${commit} was not found in the repository`, {
          statusCode: 409,
          code: 'commit_not_found',
        });
      }
      input.log?.('system', `Checking out historical commit ${commit} (detached HEAD)…`);
      await this.run(['checkout', '--detach', '--force', commit], input.directory, {
        log: input.log,
        timeoutMs: 60_000,
      });
    } else {
      input.log?.('system', `Checking out branch ${branch}…`);
      if (input.force) {
        const local = await this.run(
          ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
          input.directory,
          { allowFailure: true, timeoutMs: 15_000 },
        );
        if (local.code === 0) {
          await this.run(['checkout', '--force', branch], input.directory, {
            log: input.log,
            timeoutMs: 60_000,
          });
        } else {
          await this.checkoutBranch(input.directory, branch, input.log);
        }
      } else {
        await this.checkoutBranch(input.directory, branch, input.log);
      }
      const pull = await this.run(['pull', '--ff-only', 'origin', branch], input.directory, {
        log: input.log,
        timeoutMs: 300_000,
        allowFailure: true,
      });
      if (pull.code !== 0) {
        throw new AppError(
          `Git pull was not a fast-forward or failed: ${summarizeError(pull.stderr, 'unknown git error')}`,
          { statusCode: 409, code: 'git_pull_failed' },
        );
      }
    }

    const commit = await this.currentCommit(input.directory);
    input.log?.('system', `At commit ${commit.hash.slice(0, 8)}: ${commit.message}`);
    return { hash: commit.hash, message: commit.message };
  }

  async listBranches(directory: string): Promise<GitBranch[]> {
    if (!(await this.isRepository(directory))) return [];
    const [local, current] = await Promise.all([
      this.run(['branch', '--format=%(refname:short)'], directory, { timeoutMs: 15_000 }),
      this.run(['rev-parse', '--abbrev-ref', 'HEAD'], directory, { allowFailure: true, timeoutMs: 15_000 }),
    ]);
    const currentName = current.stdout.trim();
    const seen = new Set<string>();
    const branches: GitBranch[] = [];
    const add = (name: string, remote: boolean) => {
      const clean = remote ? name.replace(/^origin\//, '') : name;
      if (!clean || clean === 'HEAD' || seen.has(clean)) return;
      seen.add(clean);
      branches.push({ name: clean, current: clean === currentName, remote });
    };
    for (const name of local.stdout.split('\n').map((line) => line.trim()).filter(Boolean)) {
      add(name, false);
    }
    const remote = await this.run(
      ['branch', '-r', '--format=%(refname:short)'],
      directory,
      { allowFailure: true, timeoutMs: 15_000 },
    );
    for (const name of remote.stdout.split('\n').map((line) => line.trim()).filter(Boolean)) {
      if (name.includes('->')) continue;
      add(name, true);
    }
    return branches;
  }
}

function normalizeRemote(remote: string): string {
  return remote
    .trim()
    .replace(/^git@([^:]+):/, 'ssh://git@$1/')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
}
