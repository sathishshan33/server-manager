import { lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { readProjectEnv, writeProjectEnv } from '../src/modules/projects/project-env.js';

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'server-manager-env-'));
  tempDirectories.push(directory);
  return directory;
}

describe('project .env file', () => {
  it('creates, reads, and overwrites a .env file', async () => {
    const directory = await tempDir();

    const missing = await readProjectEnv(directory);
    expect(missing).toMatchObject({ exists: false, content: '', modifiedAt: null });

    const created = await writeProjectEnv(directory, 'API_KEY=one\n');
    expect(created.exists).toBe(true);
    expect(created.content).toBe('API_KEY=one\n');

    const updated = await writeProjectEnv(directory, 'API_KEY=two\nPORT=3000\n');
    expect(updated.content).toBe('API_KEY=two\nPORT=3000\n');
    await expect(readProjectEnv(directory)).resolves.toMatchObject({
      exists: true,
      content: 'API_KEY=two\nPORT=3000\n',
    });

    const info = await lstat(path.join(directory, '.env'));
    if (process.platform !== 'win32') {
      expect(info.mode & 0o777).toBe(0o600);
    }
  });

  it('rejects a symlinked .env file', async () => {
    if (process.platform === 'win32') return;
    const directory = await tempDir();
    const outside = path.join(directory, 'outside.env');
    await writeFile(outside, 'SECRET=outside\n');
    await symlink(outside, path.join(directory, '.env'));

    await expect(readProjectEnv(directory)).rejects.toThrow(/symlinked/i);
    await expect(writeProjectEnv(directory, 'SECRET=inside\n')).rejects.toThrow(/symlinked/i);
  });

  it('rejects writes when the project directory is missing', async () => {
    const directory = await tempDir();
    const missingDirectory = path.join(directory, 'missing');
    await mkdir(directory, { recursive: true });
    await expect(writeProjectEnv(missingDirectory, 'A=1\n')).rejects.toThrow(/does not exist/i);
  });
});

describe('project env unlock tokens', () => {
  it('scopes tokens to a project and session, and revokes them', () => {
    const auth = new AuthService();
    const issued = auth.issueEnvToken('project-1', 'session-1');

    expect(auth.verifyEnvToken('project-1', 'session-1', issued.token)).toBe(true);
    expect(auth.verifyEnvToken('project-2', 'session-1', issued.token)).toBe(false);
    expect(auth.verifyEnvToken('project-1', 'session-2', issued.token)).toBe(false);

    auth.revokeEnvToken(issued.token);
    expect(auth.verifyEnvToken('project-1', 'session-1', issued.token)).toBe(false);
  });

  it('invalidates all tokens when the service stops', () => {
    const auth = new AuthService();
    const issued = auth.issueEnvToken('project-1', 'session-1');
    auth.stopCleanup();
    expect(auth.verifyEnvToken('project-1', 'session-1', issued.token)).toBe(false);
  });
});
