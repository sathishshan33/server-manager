import { rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appendLogEvents,
  exportProjectLogs,
  projectEventsFile,
  queryProjectLogs,
} from '../src/modules/logs/log-files.js';

const projectIds: string[] = [];

function uniqueProjectId(): string {
  const projectId = `test-${randomUUID()}`;
  projectIds.push(projectId);
  return projectId;
}

afterEach(async () => {
  await Promise.all(
    projectIds.splice(0).map((projectId) =>
      rm(path.dirname(projectEventsFile(projectId, 'session')), {
        recursive: true,
        force: true,
      }),
    ),
  );
});

async function seed(projectId: string): Promise<void> {
  await appendLogEvents([
    {
      projectId,
      sessionId: 'session-id',
      sessionUuid: 'session-1',
      type: 'stdout',
      message: 'first line',
      timestamp: new Date('2026-01-01T00:00:01.000Z'),
    },
    {
      projectId,
      sessionId: 'session-id',
      sessionUuid: 'session-1',
      type: 'stderr',
      message: 'second line',
      timestamp: new Date('2026-01-01T00:00:02.000Z'),
    },
    {
      projectId,
      sessionId: null,
      sessionUuid: null,
      type: 'system',
      message: 'third event',
      timestamp: new Date('2026-01-01T00:00:03.000Z'),
    },
  ]);
}

describe('file-based project logs', () => {
  it('returns each page oldest-first and paginates with a cursor', async () => {
    const projectId = uniqueProjectId();
    await seed(projectId);

    const firstPage = await queryProjectLogs(projectId, { limit: 2 });
    expect(firstPage.logs.map((entry) => entry.message)).toEqual(['second line', 'third event']);
    expect(firstPage.nextCursor).toBeTruthy();

    const secondPage = await queryProjectLogs(projectId, {
      limit: 2,
      before: firstPage.nextCursor ?? undefined,
    });
    expect(secondPage.logs.map((entry) => entry.message)).toEqual(['first line']);
    expect(secondPage.nextCursor).toBeNull();
  });

  it('filters by type and search text', async () => {
    const projectId = uniqueProjectId();
    await seed(projectId);

    const system = await queryProjectLogs(projectId, { limit: 10, types: ['system'] });
    expect(system.logs.map((entry) => entry.message)).toEqual(['third event']);

    const search = await queryProjectLogs(projectId, { limit: 10, search: 'SECOND' });
    expect(search.logs.map((entry) => entry.message)).toEqual(['second line']);
  });

  it('exports the matching history oldest first', async () => {
    const projectId = uniqueProjectId();
    await seed(projectId);

    const exported = await exportProjectLogs(projectId, ['stdout', 'stderr']);
    expect(exported.map((entry) => entry.message)).toEqual(['first line', 'second line']);
  });

  it('returns an empty page when a project has no log files', async () => {
    const projectId = uniqueProjectId();
    await expect(queryProjectLogs(projectId, { limit: 10 })).resolves.toEqual({
      logs: [],
      nextCursor: null,
    });
  });

  it('preserves causal sequence ids and identical lines within the same millisecond', async () => {
    const projectId = uniqueProjectId();
    const ts = new Date('2026-01-01T00:00:05.000Z');
    await appendLogEvents([
      {
        id: 101,
        projectId,
        sessionId: null,
        sessionUuid: null,
        type: 'system',
        message: 'Starting runner',
        timestamp: ts,
      },
      {
        id: 102,
        projectId,
        sessionId: 's1',
        sessionUuid: 'u1',
        type: 'stdout',
        message: '}',
        timestamp: ts,
      },
      {
        id: 103,
        projectId,
        sessionId: 's1',
        sessionUuid: 'u1',
        type: 'stdout',
        message: '}',
        timestamp: ts,
      },
      {
        id: 104,
        projectId,
        sessionId: 's1',
        sessionUuid: 'u1',
        type: 'stderr',
        message: 'warn: deprecated option',
        timestamp: ts,
      },
    ]);

    const page = await queryProjectLogs(projectId, { limit: 10 });
    expect(page.logs.map((e) => ({ id: e.id, type: e.type, message: e.message }))).toEqual([
      { id: 101, type: 'system', message: 'Starting runner' },
      { id: 102, type: 'stdout', message: '}' },
      { id: 103, type: 'stdout', message: '}' },
      { id: 104, type: 'stderr', message: 'warn: deprecated option' },
    ]);
  });
});
