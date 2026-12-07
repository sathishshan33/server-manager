import { chmod, lstat, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ProjectEnvResponse } from '@server-manager/shared';
import { AppError } from '../../lib/errors.js';

const ENV_FILE = '.env';
const MAX_ENV_BYTES = 256 * 1024;

function envPath(directory: string): string {
  return path.join(directory, ENV_FILE);
}

export async function readProjectEnv(directory: string): Promise<ProjectEnvResponse> {
  const file = envPath(directory);
  const info = await lstat(file).catch(() => null);
  if (!info) return { exists: false, content: '', modifiedAt: null };
  if (info.isSymbolicLink()) {
    throw new AppError('Refusing to read a symlinked .env file', {
      statusCode: 409,
      code: 'env_is_symlink',
    });
  }
  if (!info.isFile()) {
    throw new AppError('.env is not a regular file', {
      statusCode: 409,
      code: 'env_not_file',
    });
  }
  if (info.size > MAX_ENV_BYTES) {
    throw new AppError('.env is larger than 256 KiB', {
      statusCode: 413,
      code: 'env_too_large',
    });
  }

  const content = await readFile(file, 'utf8');
  return {
    exists: true,
    content: content.replace(/^\uFEFF/, ''),
    modifiedAt: info.mtime.toISOString(),
  };
}

export async function writeProjectEnv(
  directory: string,
  content: string,
): Promise<ProjectEnvResponse> {
  if (Buffer.byteLength(content, 'utf8') > MAX_ENV_BYTES) {
    throw new AppError('.env is larger than 256 KiB', {
      statusCode: 413,
      code: 'env_too_large',
    });
  }

  const directoryInfo = await stat(directory).catch(() => null);
  if (!directoryInfo?.isDirectory()) {
    throw new AppError('The project directory does not exist yet. Deploy it first.', {
      statusCode: 409,
      code: 'project_directory_missing',
    });
  }

  const file = envPath(directory);
  const existing = await lstat(file).catch(() => null);
  if (existing?.isSymbolicLink()) {
    throw new AppError('Refusing to write a symlinked .env file', {
      statusCode: 409,
      code: 'env_is_symlink',
    });
  }
  if (existing && !existing.isFile()) {
    throw new AppError('.env is not a regular file', {
      statusCode: 409,
      code: 'env_not_file',
    });
  }

  await writeFile(file, content, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => undefined);
  const info = await stat(file);
  return {
    exists: true,
    content,
    modifiedAt: info.mtime.toISOString(),
  };
}
