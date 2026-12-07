import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectExecution, ProjectExecutionInput } from '@server-manager/shared';
import { assertValidCommand } from '../../lib/command.js';
import { newId } from '../../lib/crypto.js';
import { AppError, ValidationError } from '../../lib/errors.js';
import { isPathInside } from '../../lib/paths.js';

export const MAX_EXECUTIONS = 50;

export function normalizeWorkingDirectory(value?: string): string {
  const raw = (value ?? '').trim().replace(/\\/g, '/');
  if (!raw || raw === '.') return '';
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new ValidationError(
      'Execution working directory must be relative to the project directory',
    );
  }
  const segments = raw.split('/').filter((segment) => segment && segment !== '.');
  if (segments.some((segment) => segment === '..')) {
    throw new ValidationError('Execution working directory cannot leave the project directory');
  }
  if (segments.some((segment) => segment.includes('\0'))) {
    throw new ValidationError('Execution working directory is invalid');
  }
  return segments.join('/');
}

/** Resolve a relative execution directory and keep it inside the project root. */
export async function resolveExecutionCwd(
  projectDirectory: string,
  workingDirectory: string,
): Promise<string> {
  const base = path.resolve(projectDirectory);
  const target = path.resolve(base, workingDirectory || '.');
  if (target !== base && !isPathInside(target, base)) {
    throw new ValidationError('Execution working directory cannot leave the project directory');
  }

  const realBase = await realpath(base).catch(() => null);
  if (!realBase) {
    throw new ValidationError('The project directory does not exist yet. Deploy it first.');
  }
  const realTarget = await realpath(target).catch(() => null);
  if (!realTarget) {
    throw new ValidationError(
      `Execution working directory does not exist: ${workingDirectory || '.'}`,
    );
  }
  const info = await stat(realTarget).catch(() => null);
  if (!info?.isDirectory()) {
    throw new ValidationError(
      `Execution working directory is not a directory: ${workingDirectory || '.'}`,
    );
  }
  if (realTarget !== realBase && !isPathInside(realTarget, realBase)) {
    throw new ValidationError('Execution working directory resolves outside the project directory');
  }
  return realTarget;
}

/**
 * Validate a user-supplied pipeline and fill in stable ids/labels.
 * Exactly one execution must be marked as the runner.
 */
export function normalizeExecutions(input: ProjectExecutionInput[]): ProjectExecution[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new ValidationError('Add at least one execution');
  }
  if (input.length > MAX_EXECUTIONS) {
    throw new ValidationError(`A project can have at most ${MAX_EXECUTIONS} executions`);
  }

  const seenIds = new Set<string>();
  const executions = input.map((entry, index) => {
    const label = (entry.label ?? '').trim() || `Execution ${index + 1}`;
    if (label.length > 120) {
      throw new ValidationError('Execution labels must be 120 characters or fewer');
    }
    const command = entry.command.trim();
    if (!command) {
      throw new ValidationError(`Execution "${label}" needs a command`);
    }
    assertValidCommand(command, `Execution "${label}"`);
    const workingDirectory = normalizeWorkingDirectory(entry.workingDirectory);

    let id = (entry.id ?? '').trim() || newId();
    if (seenIds.has(id)) id = newId();
    seenIds.add(id);

    return { id, label, command, workingDirectory, runner: Boolean(entry.runner) };
  });

  const runners = executions.filter((execution) => execution.runner);
  if (runners.length === 0) {
    throw new ValidationError('Mark exactly one execution as the runner');
  }
  if (runners.length > 1) {
    throw new ValidationError('Only one execution can be the runner');
  }

  return executions;
}

export function serializeExecutions(executions: ProjectExecution[]): string {
  return JSON.stringify(executions);
}

/**
 * Parse the persisted pipeline. Commands are validated when saved, so this only
 * defends against manual database edits or a partially applied migration.
 */
export function parseExecutions(raw: string): ProjectExecution[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new AppError('Project executions are not valid JSON', {
      statusCode: 500,
      code: 'invalid_executions',
    });
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new AppError('Project executions are empty or malformed', {
      statusCode: 500,
      code: 'invalid_executions',
    });
  }

  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new AppError('Project executions are malformed', {
        statusCode: 500,
        code: 'invalid_executions',
      });
    }
    const record = entry as Record<string, unknown>;
    const command = typeof record.command === 'string' ? record.command.trim() : '';
    if (!command) {
      throw new AppError('Project executions are missing a command', {
        statusCode: 500,
        code: 'invalid_executions',
      });
    }
    const id = typeof record.id === 'string' && record.id.trim() ? record.id : newId();
    const label =
      typeof record.label === 'string' && record.label.trim()
        ? record.label.trim()
        : `Execution ${index + 1}`;
    const workingDirectory =
      typeof record.workingDirectory === 'string' ? record.workingDirectory : '';
    return { id, label, command, workingDirectory, runner: record.runner === true };
  });
}

export function runnerExecution(executions: ProjectExecution[]): ProjectExecution | null {
  return executions.find((execution) => execution.runner) ?? null;
}

export function requireRunnerExecution(
  executions: ProjectExecution[],
  projectName?: string,
): ProjectExecution {
  const runner = runnerExecution(executions);
  if (!runner) {
    throw new AppError(
      `No runner execution is configured${projectName ? ` for ${projectName}` : ''}. Edit the project and mark one execution as the runner.`,
      { statusCode: 409, code: 'runner_missing' },
    );
  }
  return runner;
}
