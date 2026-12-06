import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectReadmeResponse } from '@server-manager/shared';

const MAX_README_BYTES = 512 * 1024;
const README_PATTERN = /^readme(?:\.(?:md|markdown|mdown|mkd|mdx|txt))?$/i;

const EXTENSION_PRIORITY: Record<string, number> = {
  '.md': 0,
  '.markdown': 1,
  '.mdown': 2,
  '.mkd': 3,
  '.mdx': 4,
  '.txt': 5,
  '': 6,
};

function missing(): ProjectReadmeResponse {
  return { exists: false, fileName: null, content: null, truncated: false };
}

/**
 * Read the first README variant found at the project root. Paths come from
 * readdir() and are never derived from user input, so this cannot escape the
 * project directory. Symlinks are ignored by Dirent.isFile().
 */
export async function readProjectReadme(directory: string): Promise<ProjectReadmeResponse> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return missing();
  }

  const candidates = entries
    .filter((entry) => entry.isFile() && README_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => {
      const leftPriority = EXTENSION_PRIORITY[path.extname(left).toLowerCase()] ?? 99;
      const rightPriority = EXTENSION_PRIORITY[path.extname(right).toLowerCase()] ?? 99;
      if (leftPriority !== rightPriority) return leftPriority - rightPriority;
      return left.localeCompare(right);
    });

  const fileName = candidates[0];
  if (!fileName) return missing();

  const filePath = path.join(directory, fileName);
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return missing();

    const handle = await open(filePath, 'r');
    try {
      const length = Math.min(info.size, MAX_README_BYTES);
      const buffer = Buffer.alloc(length);
      if (length > 0) await handle.read(buffer, 0, length, 0);
      return {
        exists: true,
        fileName,
        content: buffer.toString('utf8').replace(/^\uFEFF/, ''),
        truncated: info.size > MAX_README_BYTES,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return missing();
  }
}
