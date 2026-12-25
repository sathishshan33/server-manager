import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { measureDirectoryBytes } from '../src/lib/disk-usage.js';

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('measureDirectoryBytes', () => {
  it('returns null for a missing directory', async () => {
    const missing = path.join(tmpdir(), `sm-missing-${Date.now()}`);
    await expect(measureDirectoryBytes(missing)).resolves.toBeNull();
  });

  it('sums file sizes across nested directories', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'sm-disk-'));
    tempDirectories.push(root);
    await mkdir(path.join(root, 'nested'), { recursive: true });
    await writeFile(path.join(root, 'a.txt'), 'a'.repeat(100));
    await writeFile(path.join(root, 'nested', 'b.txt'), 'b'.repeat(250));

    const bytes = await measureDirectoryBytes(root);
    expect(bytes).not.toBeNull();
    expect(bytes!).toBeGreaterThanOrEqual(350);
  });
});
