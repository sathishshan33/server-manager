import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  listProjectFiles,
  readProjectFile,
  writeProjectFile,
} from '../src/modules/projects/project-files.js';

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'server-manager-files-'));
  tempDirectories.push(directory);
  return directory;
}

describe('project files', () => {
  it('lists directories first and includes dotfiles', async () => {
    const root = await tempDir();
    await mkdir(path.join(root, 'src'));
    await mkdir(path.join(root, 'config'));
    await writeFile(path.join(root, '.env'), 'A=1\n');
    await writeFile(path.join(root, 'package.json'), '{}\n');

    const result = await listProjectFiles(root, '');
    expect(result.directory).toBe('');
    expect(result.entries.map((entry) => entry.name)).toEqual([
      'config',
      'src',
      '.env',
      'package.json',
    ]);
    expect(result.entries.filter((entry) => entry.type === 'directory')).toHaveLength(2);
  });

  it('reads and writes files in nested directories and creates missing parents', async () => {
    const root = await tempDir();
    const created = await writeProjectFile(root, 'config/env/prod.env', 'PORT=8080\n');
    expect(created.path).toBe('config/env/prod.env');
    expect(created.name).toBe('prod.env');

    const readBack = await readProjectFile(root, 'config/env/prod.env');
    expect(readBack.content).toBe('PORT=8080\n');

    const updated = await writeProjectFile(root, 'config/env/prod.env', 'PORT=9090\n');
    expect(updated.content).toBe('PORT=9090\n');
  });

  it('rejects path traversal and absolute paths', async () => {
    const root = await tempDir();
    await expect(listProjectFiles(root, '../')).rejects.toThrow(/escape/i);
    await expect(readProjectFile(root, '../../etc/passwd')).rejects.toThrow(/escape/i);
    await expect(writeProjectFile(root, '/tmp/evil.txt', 'nope')).rejects.toThrow(/relative/i);
  });

  it('rejects binary files when reading', async () => {
    const root = await tempDir();
    await writeFile(path.join(root, 'blob.bin'), Buffer.from([0x61, 0x00, 0x62]));
    await expect(readProjectFile(root, 'blob.bin')).rejects.toThrow(/binary/i);
  });

  it('rejects symlinks when reading or writing', async () => {
    if (process.platform === 'win32') return;
    const root = await tempDir();
    const outside = path.join(root, 'real.txt');
    await writeFile(outside, 'secret\n');
    await symlink(outside, path.join(root, 'link.txt'));

    await expect(readProjectFile(root, 'link.txt')).rejects.toThrow(/symlink/i);
    await expect(writeProjectFile(root, 'link.txt', 'overwrite')).rejects.toThrow(/symlink/i);
  });
});
