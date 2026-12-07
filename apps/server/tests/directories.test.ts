import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.js';
import { repositoryFolderName } from '../src/modules/projects/projects.service.js';
import { listDirectories, listSubdirectories } from '../src/modules/projects/directories.js';

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('repositoryFolderName', () => {
  it.each([
    ['https://github.com/user/my-api.git', 'my-api'],
    ['git@github.com:user/other-api.git', 'other-api'],
    ['ssh://git@github.com/user/service.git', 'service'],
    ['/home/user/repos/local-repo.git', 'local-repo'],
    ['https://github.com/user/trailing/', 'trailing'],
  ])('derives a folder name from %s', (url, expected) => {
    expect(repositoryFolderName(url)).toBe(expected);
  });
});

describe('directory suggestions', () => {
  it('lists matching subdirectories inside the projects root', async () => {
    const parent = path.join(config.projectsRoot, `dir-test-${randomUUID()}`);
    tempDirectories.push(parent);
    await mkdir(path.join(parent, 'alpha'), { recursive: true });
    await mkdir(path.join(parent, 'alpine'), { recursive: true });
    await mkdir(path.join(parent, 'beta'), { recursive: true });

    const all = await listDirectories(`${parent}/`, 'git');
    expect(all.map((entry) => entry.name)).toEqual(['alpha', 'alpine', 'beta']);

    const matching = await listDirectories(path.join(parent, 'al'), 'git');
    expect(matching.map((entry) => entry.name)).toEqual(['alpha', 'alpine']);
  });

  it('browses only inside the home directory for local projects', async () => {
    const directory = await mkdtemp(path.join(homedir(), 'server-manager-directory-'));
    tempDirectories.push(directory);
    await mkdir(path.join(directory, 'project-one'), { recursive: true });

    const local = await listDirectories(`${directory}/`, 'local');
    expect(local.map((entry) => entry.name)).toContain('project-one');

    const root = path.parse(homedir()).root;
    await expect(listDirectories(root, 'local')).resolves.toEqual([]);
  });

  it('rejects paths outside the projects root for git projects', async () => {
    const directory = await mkdtemp(path.join(homedir(), 'server-manager-outside-'));
    tempDirectories.push(directory);

    const outside = await listDirectories(`${directory}/`, 'git');
    expect(outside).toEqual([]);
  });

  it('lists project-relative execution directories without escaping', async () => {
    const base = path.join(config.projectsRoot, `exec-dir-test-${randomUUID()}`);
    tempDirectories.push(base);
    await mkdir(path.join(base, 'packages', 'api'), { recursive: true });
    await mkdir(path.join(base, 'apps', 'web'), { recursive: true });

    const top = await listSubdirectories(base, '', 'git');
    expect(top.map((entry) => entry.path)).toEqual(['apps', 'packages']);

    const nested = await listSubdirectories(base, 'packages/', 'git');
    expect(nested.map((entry) => entry.path)).toEqual(['packages/api']);

    await expect(listSubdirectories(base, '../', 'git')).resolves.toEqual([]);
  });
});
