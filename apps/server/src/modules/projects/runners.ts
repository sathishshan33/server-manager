import type {
  ProjectExecution,
  ProjectRunner,
  ProjectRunnerInput,
  ProjectStatus,
} from '@server-manager/shared';
import { assertValidCommand } from '../../lib/command.js';
import { newId } from '../../lib/crypto.js';
import { AppError, ValidationError } from '../../lib/errors.js';
import { normalizePort } from '../../lib/paths.js';
import { normalizeWorkingDirectory } from './executions.js';

export const MAX_RUNNERS = 50;

/**
 * Validate a user-supplied list of project runners and fill in stable ids/labels.
 * At least one runner is required.
 */
export function normalizeRunners(input: ProjectRunnerInput[]): ProjectRunner[] {
  if (!Array.isArray(input) || input.length === 0) {
    throw new ValidationError('Add at least one runner');
  }
  if (input.length > MAX_RUNNERS) {
    throw new ValidationError(`A project can have at most ${MAX_RUNNERS} runners`);
  }

  const seenIds = new Set<string>();
  return input.map((entry, index) => {
    const label = (entry.label ?? '').trim() || `Runner ${index + 1}`;
    if (label.length > 120) {
      throw new ValidationError('Runner labels must be 120 characters or fewer');
    }
    const command = entry.command.trim();
    if (!command) {
      throw new ValidationError(`Runner "${label}" needs a command`);
    }
    assertValidCommand(command, `Runner "${label}"`);
    const workingDirectory = normalizeWorkingDirectory(entry.workingDirectory);
    const port = normalizePort(entry.port);

    let id = (entry.id ?? '').trim() || newId();
    if (seenIds.has(id)) id = newId();
    seenIds.add(id);

    return { id, label, command, workingDirectory, port };
  });
}

export function serializeRunners(runners: ProjectRunner[]): string {
  return JSON.stringify(runners);
}

/**
 * Parse the persisted runners list. Gracefully returns [] if empty/null/malformed
 * so legacy migration or validation errors can handle it cleanly.
 */
export function parseRunners(raw: string | null | undefined): ProjectRunner[] {
  if (!raw || !raw.trim()) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];

  const result: ProjectRunner[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const command = typeof record.command === 'string' ? record.command.trim() : '';
    if (!command) continue;
    const id = typeof record.id === 'string' && record.id.trim() ? record.id : newId();
    const label =
      typeof record.label === 'string' && record.label.trim()
        ? record.label.trim()
        : `Runner ${index + 1}`;
    const workingDirectory =
      typeof record.workingDirectory === 'string' ? record.workingDirectory : '';
    const port =
      typeof record.port === 'number' && Number.isInteger(record.port) && record.port >= 1 && record.port <= 65535
        ? record.port
        : null;
    result.push({ id, label, command, workingDirectory, port });
  }
  return result;
}

/**
 * Aggregate per-runner statuses into a single project status badge:
 * crashed > starting > stopping > running > stopped.
 */
export function aggregateRunnerStatuses(statuses: ProjectStatus[]): ProjectStatus {
  if (statuses.includes('crashed')) return 'crashed';
  if (statuses.includes('starting')) return 'starting';
  if (statuses.includes('stopping')) return 'stopping';
  if (statuses.includes('running')) return 'running';
  return 'stopped';
}

/**
 * Extract legacy `runner: true` entries from a project's `executions` JSON
 * string into the new `runners` array and return the remaining one-shot
 * deployment executions.
 */
export function extractLegacyRunners(
  executionsRaw: string,
  projectPort: number | null,
): { runners: ProjectRunner[]; executions: ProjectExecution[] } | null {
  let value: unknown;
  try {
    value = JSON.parse(executionsRaw);
  } catch {
    return null;
  }
  if (!Array.isArray(value)) return null;

  const legacyRunners: ProjectRunner[] = [];
  const remainingExecutions: ProjectExecution[] = [];

  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const command = typeof record.command === 'string' ? record.command.trim() : '';
    if (!command) continue;
    const id = typeof record.id === 'string' && record.id.trim() ? record.id : newId();
    const label =
      typeof record.label === 'string' && record.label.trim()
        ? record.label.trim()
        : record.runner === true
          ? `Runner ${legacyRunners.length + 1}`
          : `Execution ${remainingExecutions.length + 1}`;
    const workingDirectory =
      typeof record.workingDirectory === 'string' ? record.workingDirectory : '';

    if (record.runner === true) {
      legacyRunners.push({
        id,
        label,
        command,
        workingDirectory,
        port: null,
      });
    } else {
      remainingExecutions.push({
        id,
        label,
        command,
        workingDirectory,
      });
    }
  }

  if (legacyRunners.length === 0) return null;

  // Inherit the shared project port when migrating a single legacy runner.
  if (legacyRunners.length === 1 && projectPort !== null) {
    legacyRunners[0]!.port = projectPort;
  }

  return { runners: legacyRunners, executions: remainingExecutions };
}

export function selectRunners(
  runners: ProjectRunner[],
  runnerIds?: string[],
  projectName?: string,
): ProjectRunner[] {
  if (runners.length === 0) {
    throw new AppError(
      `No runners are configured${projectName ? ` for ${projectName}` : ''}. Edit the project and add at least one runner.`,
      { statusCode: 409, code: 'runner_missing' },
    );
  }
  if (!runnerIds || runnerIds.length === 0) return runners;
  const requested = new Set(runnerIds);
  const selected = runners.filter((runner) => requested.has(runner.id));
  if (selected.length === 0) {
    throw new ValidationError('None of the selected runners exist on this project');
  }
  return selected;
}
