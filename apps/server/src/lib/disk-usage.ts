import { execFile } from 'node:child_process';
import { readdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isLinux } from './process-identity.js';

const execFileAsync = promisify(execFile);

/**
 * Measure total disk usage of a directory in bytes.
 * On Linux, prefers `du -s -B1 -- <dir>` (actual allocated bytes, matching `du -sh`).
 * Falls back to a safe recursive JS walk if `du` is unavailable or on non-Linux hosts.
 */
export async function measureDirectoryBytes(directory: string): Promise<number | null> {
  const resolved = path.resolve(directory);
  const info = await lstat(resolved).catch(() => null);
  if (!info || !info.isDirectory()) return null;

  if (isLinux) {
    try {
      const { stdout } = await execFileAsync('du', ['-s', '-B1', '--', resolved], {
        timeout: 15_000,
        maxBuffer: 64 * 1024,
      });
      const match = /^(\d+)/.exec(stdout.trim());
      if (match?.[1]) {
        const bytes = Number(match[1]);
        if (Number.isFinite(bytes) && bytes >= 0) return bytes;
      }
    } catch {
      // Fallback to -sk or recursive walk below
      try {
        const { stdout } = await execFileAsync('du', ['-sk', '--', resolved], {
          timeout: 15_000,
          maxBuffer: 64 * 1024,
        });
        const match = /^(\d+)/.exec(stdout.trim());
        if (match?.[1]) {
          const kb = Number(match[1]);
          if (Number.isFinite(kb) && kb >= 0) return kb * 1024;
        }
      } catch {
        // Fall through to recursive JS walk
      }
    }
  }

  return walkDirectorySize(resolved);
}

async function walkDirectorySize(root: string): Promise<number> {
  let total = 0;
  const stack: string[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        try {
          const st = await lstat(fullPath);
          total += st.size;
        } catch {
          // File vanished during walk; ignore.
        }
      }
    }
  }
  return total;
}
