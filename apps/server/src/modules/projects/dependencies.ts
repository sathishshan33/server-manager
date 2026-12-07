import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { promisify } from 'node:util';
import {
  PROJECT_DEPENDENCY_KINDS,
  type ProjectDependency,
  type ProjectDependencyInput,
  type ProjectStatus,
  type SystemdUnitSuggestion,
} from '@server-manager/shared';
import { newId } from '../../lib/crypto.js';
import { ValidationError } from '../../lib/errors.js';

const execFileAsync = promisify(execFile);

const SYSTEMD_UNIT_RE = /^[a-zA-Z0-9@_.:-]+$/;
const DEFAULT_WAIT_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 1_500;

export function parseDependencies(raw: string | null | undefined): ProjectDependency[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: ProjectDependency[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item as Record<string, unknown>;
      const kind = candidate.kind;
      if (
        typeof kind !== 'string' ||
        !(PROJECT_DEPENDENCY_KINDS as readonly string[]).includes(kind)
      ) {
        continue;
      }
      const target = typeof candidate.target === 'string' ? candidate.target : '';
      const id = typeof candidate.id === 'string' && candidate.id ? candidate.id : newId();
      const label = typeof candidate.label === 'string' && candidate.label ? candidate.label : undefined;
      result.push({
        id,
        kind: kind as ProjectDependency['kind'],
        target,
        ...(label ? { label } : {}),
      });
    }
    return result;
  } catch {
    return [];
  }
}

export function serializeDependencies(dependencies: ProjectDependency[]): string {
  return JSON.stringify(dependencies);
}

export function normalizeDependencies(
  inputs: ProjectDependencyInput[] | undefined,
  selfProjectId?: string,
): ProjectDependency[] {
  if (!inputs || inputs.length === 0) return [];
  if (inputs.length > 50) {
    throw new ValidationError('A project can define at most 50 dependencies');
  }

  const seen = new Set<string>();
  const normalized: ProjectDependency[] = [];

  for (const input of inputs) {
    if (!(PROJECT_DEPENDENCY_KINDS as readonly string[]).includes(input.kind)) {
      throw new ValidationError(`Unsupported dependency kind: ${String(input.kind)}`);
    }

    let target = (input.target ?? '').trim();
    if (input.kind === 'project') {
      if (!target) {
        throw new ValidationError('Project dependency must select a target project');
      }
      if (selfProjectId && target === selfProjectId) {
        throw new ValidationError('A project cannot depend on itself');
      }
    } else if (input.kind === 'systemd') {
      if (!target) {
        throw new ValidationError('Systemd dependency must specify a unit name (e.g. mariadb.service)');
      }
      if (target.length > 255 || target.startsWith('-') || !SYSTEMD_UNIT_RE.test(target)) {
        throw new ValidationError(
          `Invalid systemd unit name "${target}". Use letters, numbers, @, _, ., :, or -.`,
        );
      }
    } else if (input.kind === 'network') {
      if (target.length > 512 || /\s/.test(target)) {
        throw new ValidationError('Network dependency target cannot contain whitespace');
      }
      // Empty target means general internet connectivity.
      target = target.trim();
    }

    const dedupeKey = `${input.kind}:${target}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);

    const label = input.label?.trim();
    normalized.push({
      id: input.id?.trim() || newId(),
      kind: input.kind,
      target,
      ...(label ? { label: label.slice(0, 120) } : {}),
    });
  }

  return normalized;
}

/**
 * Returns a cycle description if adding `projectDepIds` to `projectId` creates
 * a cycle in the project dependency graph, or null when acyclic.
 */
export function detectDependencyCycle(
  projectId: string,
  projectDepIds: string[],
  allProjects: Array<{ id: string; name: string; dependencies: string }>,
): string[] | null {
  const adjacency = new Map<string, string[]>();
  const names = new Map<string, string>();
  for (const project of allProjects) {
    names.set(project.id, project.name);
    const deps = parseDependencies(project.dependencies)
      .filter((dep) => dep.kind === 'project')
      .map((dep) => dep.target);
    adjacency.set(project.id, deps);
  }
  adjacency.set(projectId, projectDepIds);

  const visited = new Set<string>();
  const stack: string[] = [projectId];

  function dfs(current: string): string[] | null {
    const nextIds = adjacency.get(current) ?? [];
    for (const nextId of nextIds) {
      if (nextId === projectId) {
        return [...stack, nextId].map((id) => names.get(id) ?? id);
      }
      if (visited.has(nextId)) continue;
      visited.add(nextId);
      stack.push(nextId);
      const found = dfs(nextId);
      if (found) return found;
      stack.pop();
    }
    return null;
  }

  return dfs(projectId);
}

/**
 * Topologically sorts projects so dependencies come before dependents.
 * Preserves sortOrder / name ordering among projects that have no pending
 * dependencies. If an unexpected cycle exists, remaining projects are appended
 * in their original order.
 */
export function sortProjectsByDependencies<
  T extends { id: string; name: string; sortOrder?: number; dependencies: string },
>(projects: T[]): T[] {
  if (projects.length <= 1) return [...projects];

  const byId = new Map(projects.map((project) => [project.id, project]));
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const project of projects) {
    inDegree.set(project.id, 0);
    dependents.set(project.id, []);
  }

  for (const project of projects) {
    const deps = parseDependencies(project.dependencies);
    const seenDeps = new Set<string>();
    for (const dep of deps) {
      if (dep.kind !== 'project') continue;
      if (dep.target === project.id || !byId.has(dep.target) || seenDeps.has(dep.target)) {
        continue;
      }
      seenDeps.add(dep.target);
      inDegree.set(project.id, (inDegree.get(project.id) ?? 0) + 1);
      dependents.get(dep.target)?.push(project.id);
    }
  }

  const comparePriority = (a: T, b: T): number => {
    const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return a.name.localeCompare(b.name);
  };

  const ready = projects
    .filter((project) => (inDegree.get(project.id) ?? 0) === 0)
    .sort(comparePriority);

  const ordered: T[] = [];
  const placed = new Set<string>();

  while (ready.length > 0) {
    const current = ready.shift()!;
    ordered.push(current);
    placed.add(current.id);

    for (const dependentId of dependents.get(current.id) ?? []) {
      const nextDegree = (inDegree.get(dependentId) ?? 0) - 1;
      inDegree.set(dependentId, nextDegree);
      if (nextDegree === 0) {
        const dependent = byId.get(dependentId);
        if (dependent) {
          ready.push(dependent);
          ready.sort(comparePriority);
        }
      }
    }
  }

  if (ordered.length < projects.length) {
    for (const project of projects) {
      if (!placed.has(project.id)) {
        ordered.push(project);
      }
    }
  }

  return ordered;
}

export function formatDependencyLabel(dep: ProjectDependency): string {
  if (dep.kind === 'project') {
    return `project:${dep.label || dep.target}`;
  }
  if (dep.kind === 'systemd') {
    return `systemd:${dep.target}`;
  }
  return dep.target ? `network:${dep.target}` : 'network:internet';
}

export async function isSystemdUnitActive(unit: string): Promise<boolean> {
  if (!SYSTEMD_UNIT_RE.test(unit) || unit.startsWith('-')) return false;

  try {
    await execFileAsync('systemctl', ['is-active', '--quiet', unit], { timeout: 3000 });
    return true;
  } catch {
    // Fall back to user-level systemd units (e.g. rootless services).
    try {
      await execFileAsync('systemctl', ['--user', 'is-active', '--quiet', unit], { timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  }
}

function tcpConnectOk(host: string, port: number, timeoutMs = 2500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (ok: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function isNetworkTargetReachable(target: string): Promise<boolean> {
  const trimmed = target.trim();
  if (!trimmed) {
    // General internet check: try connecting to public DNS resolvers over TCP/53.
    const results = await Promise.all([
      tcpConnectOk('1.1.1.1', 53, 2500),
      tcpConnectOk('8.8.8.8', 53, 2500),
    ]);
    return results.some(Boolean);
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const response = await fetch(trimmed, {
        method: 'HEAD',
        signal: AbortSignal.timeout(3000),
      });
      return response.status > 0;
    } catch {
      return false;
    }
  }

  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx > 0 && !trimmed.endsWith(']')) {
    const host = trimmed.slice(0, colonIdx).replace(/^\[|\]$/g, '');
    const portNum = Number(trimmed.slice(colonIdx + 1));
    if (host && Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
      return tcpConnectOk(host, portNum, 2500);
    }
  }

  try {
    await lookup(trimmed);
    return true;
  } catch {
    return false;
  }
}

export async function listSystemdUnits(): Promise<SystemdUnitSuggestion[]> {
  const results: SystemdUnitSuggestion[] = [];
  const seen = new Set<string>();

  const queryScope = async (scope: 'system' | 'user') => {
    const args =
      scope === 'user'
        ? ['--user', 'list-units', '--type=service,target', '--no-pager', '--no-legend', '--plain']
        : ['list-units', '--type=service,target', '--no-pager', '--no-legend', '--plain'];
    try {
      const { stdout } = await execFileAsync('systemctl', args, { timeout: 3000 });
      for (const line of stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parts = trimmed.split(/\s+/);
        const unit = parts[0];
        const activeState = parts[2] ?? 'unknown';
        const description = parts.slice(4).join(' ');
        if (!unit || !SYSTEMD_UNIT_RE.test(unit)) continue;
        const key = `${scope}:${unit}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({ unit, scope, activeState, description });
      }
    } catch {
      // systemctl may not be installed (e.g. non-systemd or Windows dev environment).
    }
  };

  await Promise.all([queryScope('system'), queryScope('user')]);
  results.sort((a, b) => a.unit.localeCompare(b.unit));
  return results;
}

export interface DependencyWaitOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  getProjectState: (projectId: string) => { name: string; status: ProjectStatus } | null;
  onWaiting?: (pendingLabels: string[]) => Promise<void> | void;
  checkSystemd?: (unit: string) => Promise<boolean>;
  checkNetwork?: (target: string) => Promise<boolean>;
}

/**
 * Waits until every dependency of a project is active/running, or throws a
 * descriptive error if a project dependency is stopped/crashed or a timeout
 * expires.
 */
export async function waitForProjectDependencies(
  dependencies: ProjectDependency[],
  options: DependencyWaitOptions,
): Promise<boolean> {
  if (dependencies.length === 0) return false;

  const timeoutMs = options.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const checkSystemd = options.checkSystemd ?? isSystemdUnitActive;
  const checkNetwork = options.checkNetwork ?? isNetworkTargetReachable;
  const deadline = Date.now() + timeoutMs;
  let notifiedWaiting = false;

  while (true) {
    const pending: string[] = [];

    for (const dep of dependencies) {
      if (dep.kind === 'project') {
        const state = options.getProjectState(dep.target);
        if (!state) {
          throw new Error(
            `Dependency project "${dep.label || dep.target}" no longer exists`,
          );
        }
        if (state.status === 'running') continue;
        if (state.status === 'starting') {
          pending.push(`project:${state.name}`);
          continue;
        }
        throw new Error(
          `Dependency project "${state.name}" is ${state.status} (must be running first)`,
        );
      } else if (dep.kind === 'systemd') {
        const active = await checkSystemd(dep.target);
        if (!active) {
          pending.push(`systemd:${dep.target}`);
        }
      } else if (dep.kind === 'network') {
        const reachable = await checkNetwork(dep.target);
        if (!reachable) {
          pending.push(dep.target ? `network:${dep.target}` : 'network:internet');
        }
      }
    }

    if (pending.length === 0) {
      return notifiedWaiting;
    }

    if (!notifiedWaiting) {
      notifiedWaiting = true;
      await options.onWaiting?.(pending);
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for dependencies: ${pending.join(', ')}`,
      );
    }

    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
}
