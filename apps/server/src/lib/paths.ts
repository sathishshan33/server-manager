import { realpath, stat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { config, expandHome } from '../config.js';
import { ValidationError } from './errors.js';

const PROTECTED_LOCAL_DIRECTORIES = [
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  '/boot',
  '/proc',
  '/sys',
  '/dev',
  '/run',
];

export function isPathInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Normalize a project directory and reject anything outside SERVER_MANAGER_PROJECTS_ROOT. */
export async function validateProjectDirectory(input: string): Promise<string> {
  if (!input || !input.trim()) throw new ValidationError('Installation directory is required');
  if (input.includes('\0')) throw new ValidationError('Installation directory is invalid');

  const expanded = expandHome(input);
  const root = path.resolve(config.projectsRoot);
  const target = path.resolve(expanded);

  if (!isPathInside(target, root)) {
    throw new ValidationError(
      `Installation directory must be inside ${root}. Server-manager refuses to manage files outside its projects root.`,
    );
  }

  // The parent may not exist yet. Validate the closest existing ancestor's real
  // path so a symlink cannot redirect the project outside the root.
  let ancestor = target;
  while (true) {
    try {
      const info = await stat(ancestor);
      if (!info.isDirectory()) {
        throw new ValidationError(`Installation directory parent is not a directory: ${ancestor}`);
      }
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) break;
      ancestor = parent;
    }
  }

  try {
    const realAncestor = await realpath(ancestor);
    const realRoot = await realpath(root).catch(async () => {
      await mkdir(root, { recursive: true, mode: 0o750 });
      return realpath(root);
    });
    if (realAncestor !== realRoot && !isPathInside(realAncestor, realRoot)) {
      throw new ValidationError(
        `Installation directory resolves outside ${realRoot} through a symlink.`,
      );
    }
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError(`Unable to validate installation directory: ${(error as Error).message}`);
  }

  return target;
}

/**
 * Local projects point at an existing folder. New projects are restricted to the
 * daemon user's home; existing directories are still validated on deploy/delete.
 * Corral never
 * clones, fetches, or checks out in this mode: it only runs the configured
 * install/build/start commands in that directory.
 */
export async function validateLocalProjectDirectory(
  input: string,
  options: { restrictToHome?: boolean } = {},
): Promise<string> {
  if (!input || !input.trim()) throw new ValidationError('Project directory is required');
  if (input.includes('\0')) throw new ValidationError('Project directory is invalid');

  const expanded = expandHome(input);
  if (!path.isAbsolute(expanded)) {
    throw new ValidationError('Local project directory must be an absolute path');
  }
  const target = path.resolve(expanded);

  let info;
  try {
    info = await stat(target);
  } catch {
    throw new ValidationError(`Local project directory does not exist: ${target}`);
  }
  if (!info.isDirectory()) {
    throw new ValidationError(`Local project path is not a directory: ${target}`);
  }

  const real = await realpath(target);
  if (real === path.parse(real).root) {
    throw new ValidationError('The filesystem root cannot be used as a project directory');
  }

  const home = await realpath(homedir()).catch(() => homedir());
  if (real === home) {
    throw new ValidationError('The home directory itself cannot be used as a project directory');
  }
  if (options.restrictToHome && !isPathInside(real, home)) {
    throw new ValidationError(
      'Local project directories must be inside your home directory. Other users and system paths are not allowed.',
    );
  }

  if (process.platform === 'linux') {
    for (const blocked of PROTECTED_LOCAL_DIRECTORIES) {
      if (real === blocked || isPathInside(real, blocked)) {
        throw new ValidationError(`System directory ${blocked} cannot be used as a project directory`);
      }
    }
  }

  return real;
}

/** Extra guard before recursively deleting a local project's directory. */
export async function assertSafeLocalDeletion(input: string): Promise<void> {
  const real = await realpath(input);
  const home = await realpath(homedir()).catch(() => homedir());
  const protectedPaths = [config.repoRoot, config.dataDir, config.projectsRoot];

  for (const protectedPath of protectedPaths) {
    const resolved = path.resolve(protectedPath);
    if (real === resolved || isPathInside(resolved, real)) {
      throw new ValidationError(
        `Refusing to delete ${real} because it contains Server-manager's own files at ${resolved}`,
      );
    }
  }

  if (real === home || isPathInside(home, real)) {
    throw new ValidationError(
      `Refusing to delete ${real} because it contains the user's home directory`,
    );
  }
}

export function normalizeBranch(branch: string): string {
  const value = branch.trim();
  if (!value) throw new ValidationError('Branch is required');
  if (
    value.startsWith('-') ||
    value.includes('..') ||
    value.includes('~') ||
    value.includes('^') ||
    value.includes(':') ||
    value.includes('\\') ||
    value.includes(' ') ||
    value.includes('\0') ||
    value.endsWith('.lock')
  ) {
    throw new ValidationError('Branch name contains invalid characters');
  }
  return value;
}

export function normalizePort(port: number | null | undefined): number | null {
  if (port === null || port === undefined) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ValidationError('Port must be an integer between 1 and 65535');
  }
  return port;
}
