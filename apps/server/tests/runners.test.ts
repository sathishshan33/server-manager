import { describe, expect, it } from 'vitest';
import {
  aggregateRunnerStatuses,
  extractLegacyRunners,
  normalizeRunners,
  parseRunners,
  selectRunners,
  serializeRunners,
} from '../src/modules/projects/runners.js';

describe('project runners', () => {
  it('validates and fills defaults while preserving order', () => {
    const runners = normalizeRunners([
      { command: 'npm start', port: 3000 },
      { id: 'worker-id', label: 'Worker', command: 'node worker.js', workingDirectory: 'packages/worker/' },
    ]);

    expect(runners).toHaveLength(2);
    expect(runners[0]).toMatchObject({
      label: 'Runner 1',
      command: 'npm start',
      workingDirectory: '',
      port: 3000,
    });
    expect(runners[0]?.id).toBeTruthy();
    expect(runners[1]).toEqual({
      id: 'worker-id',
      label: 'Worker',
      command: 'node worker.js',
      workingDirectory: 'packages/worker',
      port: null,
    });
  });

  it('rejects empty runner list, invalid commands, and invalid ports', () => {
    expect(() => normalizeRunners([])).toThrow(/at least one runner/i);
    expect(() => normalizeRunners([{ command: '   ' }])).toThrow(/needs a command/i);
    expect(() => normalizeRunners([{ command: 'npm start && echo done' }])).toThrow(/metacharacters/i);
    expect(() => normalizeRunners([{ command: 'npm start', workingDirectory: '../outside' }])).toThrow(
      /leave/i,
    );
    expect(() => normalizeRunners([{ command: 'npm start', port: 70000 }])).toThrow(/port/i);
  });

  it('round-trips runners through storage and handles malformed values', () => {
    const runners = normalizeRunners([
      { label: 'API', command: 'node api.js', port: 4000 },
      { label: 'Worker', command: 'node worker.js' },
    ]);
    expect(parseRunners(serializeRunners(runners))).toEqual(runners);
    expect(parseRunners('')).toEqual([]);
    expect(parseRunners(null)).toEqual([]);
    expect(parseRunners('not json')).toEqual([]);
  });

  it('extracts legacy runner:true executions and inherits project port for single runner', () => {
    const legacy = JSON.stringify([
      { id: 'install', label: 'Install', command: 'npm ci', workingDirectory: '', runner: false },
      { id: 'build', label: 'Build', command: 'npm run build', workingDirectory: '', runner: false },
      { id: 'start', label: 'Start', command: 'npm start', workingDirectory: 'app', runner: true },
    ]);

    const extracted = extractLegacyRunners(legacy, 8080);
    expect(extracted).not.toBeNull();
    expect(extracted!.runners).toEqual([
      { id: 'start', label: 'Start', command: 'npm start', workingDirectory: 'app', port: 8080 },
    ]);
    expect(extracted!.executions).toEqual([
      { id: 'install', label: 'Install', command: 'npm ci', workingDirectory: '' },
      { id: 'build', label: 'Build', command: 'npm run build', workingDirectory: '' },
    ]);
  });

  it('returns null when no legacy runner:true entry exists', () => {
    const clean = JSON.stringify([
      { id: 'build', label: 'Build', command: 'npm run build', workingDirectory: '' },
    ]);
    expect(extractLegacyRunners(clean, 3000)).toBeNull();
  });

  it('aggregates mixed runner statuses with correct priority', () => {
    expect(aggregateRunnerStatuses([])).toBe('stopped');
    expect(aggregateRunnerStatuses(['stopped', 'stopped'])).toBe('stopped');
    expect(aggregateRunnerStatuses(['running', 'stopped'])).toBe('running');
    expect(aggregateRunnerStatuses(['running', 'stopping'])).toBe('stopping');
    expect(aggregateRunnerStatuses(['running', 'starting'])).toBe('starting');
    expect(aggregateRunnerStatuses(['running', 'crashed'])).toBe('crashed');
  });

  it('selects runners preserving configured order', () => {
    const runners = normalizeRunners([
      { id: 'r1', label: 'API', command: 'node api.js' },
      { id: 'r2', label: 'Worker', command: 'node worker.js' },
      { id: 'r3', label: 'Cron', command: 'node cron.js' },
    ]);
    expect(selectRunners(runners).map((r) => r.id)).toEqual(['r1', 'r2', 'r3']);
    expect(selectRunners(runners, ['r3', 'r1']).map((r) => r.id)).toEqual(['r1', 'r3']);
    expect(() => selectRunners(runners, ['missing'])).toThrow(/none of the selected/i);
  });
});
