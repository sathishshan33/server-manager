import { describe, expect, it } from 'vitest';
import {
  detectDependencyCycle,
  normalizeDependencies,
  parseDependencies,
  serializeDependencies,
  sortProjectsByDependencies,
  waitForProjectDependencies,
} from '../src/modules/projects/dependencies.js';

describe('dependencies', () => {
  it('normalizes and deduplicates dependencies', () => {
    const deps = normalizeDependencies(
      [
        { kind: 'systemd', target: ' mariadb.service ' },
        { kind: 'systemd', target: 'mariadb.service' },
        { kind: 'network', target: '' },
        { kind: 'project', target: 'proj-a', label: 'API' },
      ],
      'proj-self',
    );

    expect(deps).toHaveLength(3);
    expect(deps[0]?.kind).toBe('systemd');
    expect(deps[0]?.target).toBe('mariadb.service');
    expect(deps[1]?.kind).toBe('network');
    expect(deps[1]?.target).toBe('');
    expect(deps[2]?.kind).toBe('project');
    expect(deps[2]?.label).toBe('API');
  });

  it('rejects self-dependency and unsafe systemd unit names', () => {
    expect(() =>
      normalizeDependencies([{ kind: 'project', target: 'proj-self' }], 'proj-self'),
    ).toThrow(/itself/);

    expect(() =>
      normalizeDependencies([{ kind: 'systemd', target: '--help' }]),
    ).toThrow(/Invalid systemd unit name/);

    expect(() =>
      normalizeDependencies([{ kind: 'systemd', target: 'foo;rm -rf /' }]),
    ).toThrow(/Invalid systemd unit name/);
  });

  it('detects dependency cycles', () => {
    const all = [
      { id: 'a', name: 'Service A', dependencies: serializeDependencies([{ id: '1', kind: 'project', target: 'b' }]) },
      { id: 'b', name: 'Service B', dependencies: serializeDependencies([{ id: '2', kind: 'project', target: 'c' }]) },
      { id: 'c', name: 'Service C', dependencies: '[]' },
    ];

    // Adding c -> a creates cycle A -> B -> C -> A
    const cycle = detectDependencyCycle('c', ['a'], all);
    expect(cycle).not.toBeNull();
    expect(cycle).toContain('Service A');

    // Adding c -> d (or nothing) is acyclic
    expect(detectDependencyCycle('c', [], all)).toBeNull();
  });

  it('topologically sorts projects while respecting sortOrder', () => {
    const projects = [
      {
        id: 'web',
        name: 'Web',
        sortOrder: 0,
        dependencies: serializeDependencies([{ id: '1', kind: 'project', target: 'api' }]),
      },
      {
        id: 'worker',
        name: 'Worker',
        sortOrder: 1,
        dependencies: serializeDependencies([{ id: '2', kind: 'project', target: 'db' }]),
      },
      {
        id: 'api',
        name: 'API',
        sortOrder: 2,
        dependencies: serializeDependencies([{ id: '3', kind: 'project', target: 'db' }]),
      },
      {
        id: 'db',
        name: 'DB Helper',
        sortOrder: 3,
        dependencies: '[]',
      },
    ];

    const sorted = sortProjectsByDependencies(projects).map((p) => p.id);
    expect(sorted.indexOf('db')).toBeLessThan(sorted.indexOf('api'));
    expect(sorted.indexOf('db')).toBeLessThan(sorted.indexOf('worker'));
    expect(sorted.indexOf('api')).toBeLessThan(sorted.indexOf('web'));
  });

  it('waits for systemd and network dependencies until active', async () => {
    let checks = 0;
    let waited = false;

    const deps = parseDependencies(
      serializeDependencies([
        { id: '1', kind: 'systemd', target: 'mariadb.service' },
        { id: '2', kind: 'network', target: '' },
      ]),
    );

    const didWait = await waitForProjectDependencies(deps, {
      pollIntervalMs: 10,
      timeoutMs: 500,
      getProjectState: () => null,
      onWaiting: () => {
        waited = true;
      },
      checkSystemd: async () => {
        checks += 1;
        return checks >= 3;
      },
      checkNetwork: async () => true,
    });

    expect(waited).toBe(true);
    expect(didWait).toBe(true);
    expect(checks).toBe(3);
  });

  it('fails immediately when a dependency project is stopped', async () => {
    const deps = parseDependencies(
      serializeDependencies([{ id: '1', kind: 'project', target: 'db', label: 'DB' }]),
    );

    await expect(
      waitForProjectDependencies(deps, {
        pollIntervalMs: 10,
        timeoutMs: 500,
        getProjectState: () => ({ name: 'DB', status: 'stopped' }),
      }),
    ).rejects.toThrow(/stopped/);
  });
});
