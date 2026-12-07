import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { DirectorySuggestion } from '@server-manager/shared';
import { config, expandHome } from '../../config.js';
import { isPathInside } from '../../lib/paths.js';

const MAX_SUGGESTIONS = 12;

/**
 * List immediate subdirectories relevant to the text typed in a directory
 * field. Git projects are confined to the projects root; local projects are
 * confined to the daemon user's home directory.
 */
export async function listDirectories(
  input: string,
  scope: 'git' | 'local',
): Promise<DirectorySuggestion[]> {
  const raw = input.trim();
  const homeInput = path.resolve(homedir());
  const base = scope === 'git' ? path.resolve(config.projectsRoot) : homeInput;
  const realBase = await realpath(base).catch(() => base);
  const realHome = await realpath(homeInput).catch(() => homeInput);
  const expanded = raw ? expandHome(raw) : '';
  const target = expanded
    ? path.isAbsolute(expanded)
      ? path.resolve(expanded)
      : path.resolve(base, expanded)
    : base;

  const endsWithSeparator = /[\\/]$/.test(raw);
  let directory = target;
  let prefix = '';

  if (raw && !endsWithSeparator) {
    directory = path.dirname(target);
    prefix = path.basename(target);
  }

  if (scope === 'git') {
    const root = path.resolve(config.projectsRoot);
    if (target === root || target === homeInput) {
      directory = target;
      prefix = '';
    }
  } else if (target === homeInput) {
    directory = homeInput;
    prefix = '';
  }

  const realDirectory = await realpath(directory).catch(() => null);
  if (!realDirectory) return [];

  if (scope === 'git') {
    const insideRoot = realDirectory === realBase || isPathInside(realDirectory, realBase);
    if (!insideRoot) {
      // Let users navigate from their home down to the projects root instead of
      // showing nothing until they type the exact root path.
      const rootInsideDirectory = isPathInside(realBase, realDirectory);
      const directoryInsideHome =
        realDirectory === realHome || isPathInside(realDirectory, realHome);
      if (!rootInsideDirectory || !directoryInsideHome) return [];

      const segment = path.relative(realDirectory, realBase).split(path.sep)[0];
      if (!segment || !segment.toLowerCase().startsWith(prefix.toLowerCase())) return [];
      const suggestionPath = path.join(realDirectory, segment);
      const info = await stat(suggestionPath).catch(() => null);
      return info?.isDirectory() ? [{ name: segment, path: suggestionPath }] : [];
    }
  } else if (realDirectory !== realHome && !isPathInside(realDirectory, realHome)) {
    // Never expose the filesystem root or another user's home directory.
    return [];
  }

  const info = await stat(realDirectory).catch(() => null);
  if (!info?.isDirectory()) return [];

  const entries = await readdir(realDirectory, { withFileTypes: true }).catch(() => []);
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() && entry.name.toLowerCase().startsWith(prefix.toLowerCase()),
    )
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => ({
      name: entry.name,
      path: path.join(realDirectory, entry.name),
    }));
}
