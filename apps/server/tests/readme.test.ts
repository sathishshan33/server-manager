import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readProjectReadme } from '../src/modules/projects/readme.js';

const tempDirectories: string[] = [];

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'server-manager-readme-'));
  tempDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('project readme', () => {
  it('reads README.md from the project root', async () => {
    const directory = await tempDir();
    await writeFile(path.join(directory, 'README.md'), '# Hello\n\nBody');

    await expect(readProjectReadme(directory)).resolves.toEqual({
      exists: true,
      fileName: 'README.md',
      content: '# Hello\n\nBody',
      truncated: false,
    });
  });

  it('prefers markdown variants over text and ignores unrelated files', async () => {
    const directory = await tempDir();
    await writeFile(path.join(directory, 'README.txt'), 'text');
    await writeFile(path.join(directory, 'README.markdown'), 'markdown');
    await writeFile(path.join(directory, 'notes.md'), 'notes');

    const result = await readProjectReadme(directory);
    expect(result.fileName).toBe('README.markdown');
    expect(result.content).toBe('markdown');
  });

  it('returns a missing result when the directory has no README', async () => {
    const directory = await tempDir();
    await expect(readProjectReadme(directory)).resolves.toEqual({
      exists: false,
      fileName: null,
      content: null,
      truncated: false,
    });
  });

  it('ignores a directory named README.md', async () => {
    const directory = await tempDir();
    await mkdir(path.join(directory, 'README.md'));

    await expect(readProjectReadme(directory)).resolves.toMatchObject({ exists: false });
  });

  it('strips a UTF-8 byte order mark', async () => {
    const directory = await tempDir();
    await writeFile(path.join(directory, 'README.md'), '\uFEFF# Title');

    const result = await readProjectReadme(directory);
    expect(result.content).toBe('# Title');
  });
});
