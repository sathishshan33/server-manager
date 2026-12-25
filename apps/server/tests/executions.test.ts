import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  normalizeExecutions,
  normalizeManualExecutions,
  parseExecutions,
  parseManualExecutions,
  requireRunnerExecution,
  resolveExecutionCwd,
  serializeExecutions,
  serializeManualExecutions,
} from '../src/modules/projects/executions.js';

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('project executions', () => {
  it('fills ids and labels while preserving order', () => {
    const executions = normalizeExecutions([
      { command: 'npm ci' },
      { id: 'runner-id', label: 'Start', command: 'npm start', runner: true },
    ]);

    expect(executions).toHaveLength(2);
    expect(executions[0]).toMatchObject({
      label: 'Execution 1',
      command: 'npm ci',
      runner: false,
    });
    expect(executions[0]?.id).toBeTruthy();
    expect(executions[1]).toEqual({
      id: 'runner-id',
      label: 'Start',
      command: 'npm start',
      workingDirectory: '',
      runner: true,
    });
  });

  it('rejects a pipeline without a runner', () => {
    expect(() => normalizeExecutions([{ command: 'npm ci' }])).toThrow(/runner/i);
  });

  it('rejects more than one runner', () => {
    expect(() =>
      normalizeExecutions([
        { command: 'npm ci', runner: true },
        { command: 'npm start', runner: true },
      ]),
    ).toThrow(/only one/i);
  });

  it('rejects empty commands and shell metacharacters', () => {
    expect(() => normalizeExecutions([{ command: '   ', runner: true }])).toThrow(
      /needs a command/i,
    );
    expect(() =>
      normalizeExecutions([{ command: 'npm ci && npm run build', runner: true }]),
    ).toThrow(/metacharacters/i);
  });

  it('round-trips a pipeline through storage', () => {
    const executions = normalizeExecutions([
      { command: 'node setup.js' },
      { label: 'Runner', command: 'node server.js', runner: true },
    ]);
    expect(parseExecutions(serializeExecutions(executions))).toEqual(executions);
  });

  it('normalizes working directories and rejects escapes', () => {
    const [execution] = normalizeExecutions([
      { command: 'npm ci', workingDirectory: 'packages/api/', runner: true },
    ]);
    expect(execution?.workingDirectory).toBe('packages/api');

    expect(() =>
      normalizeExecutions([{ command: 'npm ci', workingDirectory: '../outside', runner: true }]),
    ).toThrow(/leave/i);
    expect(() =>
      normalizeExecutions([{ command: 'npm ci', workingDirectory: '/tmp', runner: true }]),
    ).toThrow(/relative/i);
  });

  it('resolves execution directories inside the project only', async () => {
    const project = await mkdtemp(path.join(tmpdir(), 'server-manager-exec-'));
    tempDirectories.push(project);
    await mkdir(path.join(project, 'packages', 'api'), { recursive: true });

    const resolved = await resolveExecutionCwd(project, 'packages/api');
    expect(resolved).toBe(await realpath(path.join(project, 'packages', 'api')));

    await expect(resolveExecutionCwd(project, '../outside')).rejects.toThrow(/leave/i);
    await expect(resolveExecutionCwd(project, 'missing')).resolves.toBe(
      path.join(project, 'missing'),
    );
  });

  it('returns the configured runner and fails when it is missing', () => {
    const executions = normalizeExecutions([
      { command: 'node setup.js' },
      { label: 'Runner', command: 'node server.js', runner: true },
    ]);
    expect(requireRunnerExecution(executions).command).toBe('node server.js');

    expect(() =>
      requireRunnerExecution([
        {
          id: 'one',
          label: 'One',
          command: 'node setup.js',
          workingDirectory: '',
          runner: false,
        },
      ]),
    ).toThrow(/no runner/i);
  });

  it('rejects malformed stored pipelines', () => {
    expect(() => parseExecutions('not json')).toThrow(/valid json/i);
    expect(() => parseExecutions('[]')).toThrow(/empty or malformed/i);
  });
});

describe('project manual executions', () => {
  it('allows empty lists and fills ids/labels while preserving order', () => {
    expect(normalizeManualExecutions(undefined)).toEqual([]);
    expect(normalizeManualExecutions([])).toEqual([]);

    const manual = normalizeManualExecutions([
      { command: 'npm run migrate' },
      { id: 'seed-id', label: 'Seed', command: 'npm run seed', workingDirectory: 'packages/db/' },
    ]);

    expect(manual).toHaveLength(2);
    expect(manual[0]).toMatchObject({
      label: 'Manual 1',
      command: 'npm run migrate',
      workingDirectory: '',
    });
    expect(manual[0]?.id).toBeTruthy();
    expect(manual[1]).toEqual({
      id: 'seed-id',
      label: 'Seed',
      command: 'npm run seed',
      workingDirectory: 'packages/db',
    });
  });

  it('rejects invalid commands and escaping working directories', () => {
    expect(() => normalizeManualExecutions([{ command: '   ' }])).toThrow(/needs a command/i);
    expect(() => normalizeManualExecutions([{ command: 'echo hi && whoami' }])).toThrow(
      /metacharacters/i,
    );
    expect(() =>
      normalizeManualExecutions([{ command: 'npm run seed', workingDirectory: '../outside' }]),
    ).toThrow(/leave/i);
  });

  it('round-trips through storage and handles malformed values gracefully', () => {
    const manual = normalizeManualExecutions([
      { label: 'Migrate', command: 'npm run migrate' },
    ]);
    expect(parseManualExecutions(serializeManualExecutions(manual))).toEqual(manual);
    expect(parseManualExecutions('')).toEqual([]);
    expect(parseManualExecutions(null)).toEqual([]);
    expect(parseManualExecutions('not json')).toEqual([]);
  });
});
