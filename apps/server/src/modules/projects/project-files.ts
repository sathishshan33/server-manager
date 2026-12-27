import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import type {
  ProjectFileEntry,
  ProjectFileListResponse,
  ProjectFileResponse,
} from '@server-manager/shared';
import { AppError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { isPathInside } from '../../lib/paths.js';

export const MAX_PROJECT_FILE_BYTES = 512 * 1024;
const BINARY_CHECK_BYTES = 8192;

function normalizeRelativePath(input: string, options: { allowEmpty: boolean }): string {
  if (input.includes('\0')) {
    throw new ValidationError('File path contains invalid characters');
  }
  const replaced = input.trim().replace(/\\/g, '/');
  if (!replaced || replaced === '.' || replaced === './') {
    if (options.allowEmpty) return '';
    throw new ValidationError('File path is required');
  }
  if (replaced.startsWith('/') || /^[A-Za-z]:/.test(replaced)) {
    throw new ValidationError('File path must be relative to the project root');
  }
  const normalized = path.posix.normalize(replaced).replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!normalized || normalized === '.') {
    if (options.allowEmpty) return '';
    throw new ValidationError('File path is required');
  }
  if (normalized === '..' || normalized.startsWith('../')) {
    throw new ValidationError('File path cannot escape the project root');
  }
  return normalized;
}

async function resolveProjectRoot(directory: string): Promise<string> {
  const info = await stat(directory).catch(() => null);
  if (!info?.isDirectory()) {
    throw new AppError('The project directory does not exist yet. Deploy it first.', {
      statusCode: 409,
      code: 'project_directory_missing',
    });
  }
  return realpath(directory);
}

async function assertNoSymlinkAncestors(
  realRoot: string,
  relativePath: string,
  options: { allowMissingLeaf: boolean; requireExistingDirs?: boolean },
): Promise<string> {
  const segments = relativePath ? relativePath.split('/').filter(Boolean) : [];
  let current = realRoot;

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!;
    const isLeaf = i === segments.length - 1;
    current = path.join(current, segment);

    if (!isPathInside(current, realRoot)) {
      throw new ValidationError('File path cannot escape the project root');
    }

    const info = await lstat(current).catch(() => null);
    if (!info) {
      if (isLeaf && options.allowMissingLeaf) return current;
      if (!isLeaf && !options.requireExistingDirs) return path.join(realRoot, ...segments);
      throw new NotFoundError(`Path not found: ${relativePath}`);
    }
    if (info.isSymbolicLink()) {
      throw new AppError('Refusing to access a symlink inside the project', {
        statusCode: 409,
        code: 'file_is_symlink',
      });
    }
    if (!isLeaf && !info.isDirectory()) {
      throw new AppError(`Parent path is not a directory: ${relativePath}`, {
        statusCode: 409,
        code: 'parent_not_directory',
      });
    }
  }

  return current;
}

export function normalizeProjectRelativeFilePath(input: string): string {
  return normalizeRelativePath(input, { allowEmpty: false });
}

export function parseBackupFiles(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      try {
        const normalized = normalizeRelativePath(item, { allowEmpty: false });
        if (!seen.has(normalized)) {
          seen.add(normalized);
          result.push(normalized);
        }
      } catch {
        // Ignore invalid stored entries
      }
    }
    return result;
  } catch {
    return [];
  }
}

export function serializeBackupFiles(files: string[]): string {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const file of files) {
    const clean = normalizeRelativePath(file, { allowEmpty: false });
    if (!seen.has(clean)) {
      seen.add(clean);
      normalized.push(clean);
    }
  }
  normalized.sort((a, b) => a.localeCompare(b));
  return JSON.stringify(normalized);
}

export async function listProjectFiles(
  directory: string,
  relativeDir = '',
  backupFiles: string[] = [],
): Promise<ProjectFileListResponse> {
  const realRoot = await resolveProjectRoot(directory);
  const normalized = normalizeRelativePath(relativeDir, { allowEmpty: true });
  const backupSet = new Set(backupFiles);
  const targetDir = normalized
    ? await assertNoSymlinkAncestors(realRoot, normalized, {
        allowMissingLeaf: false,
        requireExistingDirs: true,
      })
    : realRoot;

  const dirInfo = await lstat(targetDir).catch(() => null);
  if (!dirInfo) {
    throw new NotFoundError(`Directory not found: ${normalized || '.'}`);
  }
  if (dirInfo.isSymbolicLink()) {
    throw new AppError('Refusing to browse a symlinked directory', {
      statusCode: 409,
      code: 'file_is_symlink',
    });
  }
  if (!dirInfo.isDirectory()) {
    throw new AppError('Target path is not a directory', {
      statusCode: 409,
      code: 'not_a_directory',
    });
  }

  const dirents = await readdir(targetDir, { withFileTypes: true });
  const entries: ProjectFileEntry[] = await Promise.all(
    dirents.map(async (dirent) => {
      const entryRel = normalized ? `${normalized}/${dirent.name}` : dirent.name;
      const fullPath = path.join(targetDir, dirent.name);
      const isSymlink = dirent.isSymbolicLink();
      const info = await lstat(fullPath).catch(() => null);
      const isDirectory = !isSymlink && (dirent.isDirectory() || Boolean(info?.isDirectory()));
      return {
        name: dirent.name,
        path: entryRel,
        type: isDirectory ? 'directory' : 'file',
        size: isDirectory ? 0 : info?.size ?? 0,
        modifiedAt: info?.mtime ? info.mtime.toISOString() : null,
        isSymlink,
        backupBeforeDeploy: !isDirectory && !isSymlink && backupSet.has(entryRel),
      } satisfies ProjectFileEntry;
    }),
  );

  entries.sort((left, right) => {
    if (left.type !== right.type) return left.type === 'directory' ? -1 : 1;
    return left.name.localeCompare(right.name);
  });

  return {
    directory: normalized,
    entries,
  };
}

export async function readProjectFile(
  directory: string,
  relativePath: string,
): Promise<ProjectFileResponse> {
  const realRoot = await resolveProjectRoot(directory);
  const normalized = normalizeRelativePath(relativePath, { allowEmpty: false });
  const filePath = await assertNoSymlinkAncestors(realRoot, normalized, {
    allowMissingLeaf: false,
    requireExistingDirs: true,
  });

  const info = await lstat(filePath).catch(() => null);
  if (!info) {
    throw new NotFoundError(`File not found: ${normalized}`);
  }
  if (info.isSymbolicLink()) {
    throw new AppError('Refusing to read a symlinked file', {
      statusCode: 409,
      code: 'file_is_symlink',
    });
  }
  if (!info.isFile()) {
    throw new AppError('Target path is not a regular file', {
      statusCode: 409,
      code: 'file_not_regular',
    });
  }
  if (info.size > MAX_PROJECT_FILE_BYTES) {
    throw new AppError(`File is larger than ${Math.round(MAX_PROJECT_FILE_BYTES / 1024)} KiB`, {
      statusCode: 413,
      code: 'file_too_large',
    });
  }

  const buffer = await readFile(filePath);
  const sample = buffer.subarray(0, Math.min(buffer.length, BINARY_CHECK_BYTES));
  if (sample.includes(0)) {
    throw new AppError('Binary files cannot be edited in the text editor', {
      statusCode: 415,
      code: 'file_is_binary',
    });
  }

  return {
    path: normalized,
    name: path.posix.basename(normalized),
    exists: true,
    content: buffer.toString('utf8'),
    size: info.size,
    modifiedAt: info.mtime.toISOString(),
  };
}

export async function writeProjectFile(
  directory: string,
  relativePath: string,
  content: string,
): Promise<ProjectFileResponse> {
  const byteLength = Buffer.byteLength(content, 'utf8');
  if (byteLength > MAX_PROJECT_FILE_BYTES) {
    throw new AppError(`File is larger than ${Math.round(MAX_PROJECT_FILE_BYTES / 1024)} KiB`, {
      statusCode: 413,
      code: 'file_too_large',
    });
  }

  const realRoot = await resolveProjectRoot(directory);
  const normalized = normalizeRelativePath(relativePath, { allowEmpty: false });
  const filePath = await assertNoSymlinkAncestors(realRoot, normalized, {
    allowMissingLeaf: true,
    requireExistingDirs: false,
  });

  const existing = await lstat(filePath).catch(() => null);
  if (existing?.isSymbolicLink()) {
    throw new AppError('Refusing to write a symlinked file', {
      statusCode: 409,
      code: 'file_is_symlink',
    });
  }
  if (existing && !existing.isFile()) {
    throw new AppError('Target path is not a regular file', {
      statusCode: 409,
      code: 'file_not_regular',
    });
  }

  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, 'utf8');
  const info = await stat(filePath);

  return {
    path: normalized,
    name: path.posix.basename(normalized),
    exists: true,
    content,
    size: info.size,
    modifiedAt: info.mtime.toISOString(),
  };
}

/**
 * Copy all marked project files into an isolated backup directory outside the
 * project root before checkout.
 */
export async function backupMarkedProjectFiles(
  directory: string,
  backupDir: string,
  relativePaths: string[],
): Promise<{ backedUp: string[]; missing: string[] }> {
  const uniquePaths = Array.from(
    new Set(relativePaths.map((p) => normalizeRelativePath(p, { allowEmpty: false }))),
  );
  if (uniquePaths.length === 0) return { backedUp: [], missing: [] };

  const realRoot = await resolveProjectRoot(directory);
  const backedUp: string[] = [];
  const missing: string[] = [];

  for (const rel of uniquePaths) {
    let sourcePath: string;
    try {
      sourcePath = await assertNoSymlinkAncestors(realRoot, rel, {
        allowMissingLeaf: true,
        requireExistingDirs: false,
      });
    } catch (error) {
      if (error instanceof NotFoundError) {
        missing.push(rel);
        continue;
      }
      throw error;
    }

    const info = await lstat(sourcePath).catch(() => null);
    if (!info) {
      missing.push(rel);
      continue;
    }
    if (info.isSymbolicLink()) {
      throw new AppError(`Refusing to back up symlinked file: ${rel}`, {
        statusCode: 409,
        code: 'file_is_symlink',
      });
    }
    if (!info.isFile()) {
      throw new AppError(`Marked backup path is not a regular file: ${rel}`, {
        statusCode: 409,
        code: 'file_not_regular',
      });
    }

    const destPath = path.join(backupDir, ...rel.split('/'));
    await mkdir(path.dirname(destPath), { recursive: true, mode: 0o700 });
    await copyFile(sourcePath, destPath);
    await chmod(destPath, 0o600).catch(() => undefined);
    backedUp.push(rel);
  }

  return { backedUp, missing };
}

/**
 * Restore previously backed-up files into the project directory and remove the
 * backup directory afterward. If any restore fails, the backup directory is
 * preserved so no data is lost.
 */
export async function restoreMarkedProjectFiles(
  directory: string,
  backupDir: string,
  backedUpPaths: string[],
): Promise<void> {
  if (backedUpPaths.length === 0) {
    await cleanupBackupDirectory(backupDir);
    return;
  }

  const realRoot = await resolveProjectRoot(directory);
  const failures: string[] = [];

  for (const rel of backedUpPaths) {
    const normalized = normalizeRelativePath(rel, { allowEmpty: false });
    const backupPath = path.join(backupDir, ...normalized.split('/'));
    try {
      const targetPath = path.join(realRoot, ...normalized.split('/'));
      if (!isPathInside(targetPath, realRoot)) {
        throw new ValidationError(`File path cannot escape the project root: ${normalized}`);
      }
      const existing = await lstat(targetPath).catch(() => null);
      if (existing?.isSymbolicLink()) {
        // Never follow a symlink planted by a checkout.
        await unlink(targetPath);
      } else if (existing && !existing.isFile()) {
        throw new AppError(`Target path is not a regular file: ${normalized}`, {
          statusCode: 409,
          code: 'file_not_regular',
        });
      }
      await mkdir(path.dirname(targetPath), { recursive: true });
      await copyFile(backupPath, targetPath);
    } catch (error) {
      failures.push(`${normalized}: ${(error as Error).message}`);
    }
  }

  if (failures.length > 0) {
    throw new AppError(`Failed to restore backup file(s): ${failures.join('; ')}`, {
      statusCode: 500,
      code: 'backup_restore_failed',
    });
  }

  await cleanupBackupDirectory(backupDir);
}

export async function cleanupBackupDirectory(backupDir: string): Promise<void> {
  await rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
}
