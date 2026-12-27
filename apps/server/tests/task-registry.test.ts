import { afterEach, describe, expect, it } from 'vitest';
import { ConflictError } from '../src/lib/errors.js';
import { taskRegistry } from '../src/lib/task-registry.js';
import { cleanLogLine } from '../src/modules/logs/log-manager.js';

afterEach(() => {
  taskRegistry.reset();
});

describe('taskRegistry duplicate prevention & refresh sync', () => {
  it('prevents duplicate deployments on the same project and buffers live logs', () => {
    taskRegistry.beginDeployment({
      deploymentId: 'dep-1',
      projectId: 'proj-1',
      projectName: 'API',
      branch: 'main',
      trigger: 'manual',
      totalSteps: 7,
    });

    expect(() =>
      taskRegistry.beginDeployment({
        deploymentId: 'dep-2',
        projectId: 'proj-1',
        projectName: 'API',
        branch: 'main',
        trigger: 'manual',
        totalSteps: 7,
      }),
    ).toThrow(ConflictError);

    // Lifecycle actions on the same project are blocked during active deployment
    expect(() => taskRegistry.beginProjectAction('proj-1', 'restart')).toThrow(ConflictError);

    taskRegistry.updateDeploymentStep('proj-1', 3, 7, 'npm run build');
    taskRegistry.appendDeploymentLog('proj-1', '[2026-01-01T00:00:00.000Z] [system] Step 3/7\n');
    taskRegistry.appendDeploymentLog('proj-1', '[2026-01-01T00:00:01.000Z] [stdout] Building...\n');

    expect(taskRegistry.getLiveDeploymentLogs('dep-1')).toContain('[stdout] Building...');
    expect(taskRegistry.snapshot().deployments[0]).toMatchObject({
      deploymentId: 'dep-1',
      projectId: 'proj-1',
      step: 3,
      totalSteps: 7,
      stepMessage: 'npm run build',
    });

    taskRegistry.endDeployment('proj-1');
    expect(taskRegistry.getLiveDeploymentLogs('dep-1')).toBeNull();
    expect(taskRegistry.snapshot().deployments).toHaveLength(0);
  });

  it('prevents duplicate manual executions and retains recent results until project removal', () => {
    taskRegistry.beginManualExecution({
      projectId: 'proj-1',
      executionId: 'exec-1',
      label: 'Migrate',
      command: 'npm run migrate',
      workingDirectory: '',
    });

    expect(() =>
      taskRegistry.beginManualExecution({
        projectId: 'proj-1',
        executionId: 'exec-1',
        label: 'Migrate',
        command: 'npm run migrate',
        workingDirectory: '',
      }),
    ).toThrow(ConflictError);

    taskRegistry.appendManualExecutionLog('proj-1', {
      type: 'stdout',
      message: 'Applying 001.sql',
      timestamp: '2026-01-01T00:00:00.000Z',
    });
    expect(taskRegistry.snapshot().manualExecutions[0]?.logs).toHaveLength(1);

    taskRegistry.finishManualExecution('proj-1', {
      executionId: 'exec-1',
      label: 'Migrate',
      command: 'npm run migrate',
      workingDirectory: '',
      status: 'success',
      exitCode: 0,
      durationMs: 420,
      output: 'Applying 001.sql',
      logs: [
        {
          type: 'stdout',
          message: 'Applying 001.sql',
          timestamp: '2026-01-01T00:00:00.000Z',
        },
      ],
      error: null,
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:00.420Z',
    });

    expect(taskRegistry.snapshot().manualExecutions).toHaveLength(0);
    expect(taskRegistry.snapshot().recentManualResults['proj-1']?.['exec-1']?.status).toBe(
      'success',
    );

    taskRegistry.removeProject('proj-1');
    expect(taskRegistry.snapshot().recentManualResults['proj-1']).toBeUndefined();
  });

  it('prevents duplicate group actions and tracks sequential progress', () => {
    taskRegistry.beginGroupAction({
      groupId: 'grp-1',
      groupName: 'Core',
      action: 'start',
      totalCount: 3,
    });

    expect(() =>
      taskRegistry.beginGroupAction({
        groupId: 'grp-1',
        groupName: 'Core',
        action: 'restart',
        totalCount: 3,
      }),
    ).toThrow(ConflictError);

    taskRegistry.updateGroupAction('grp-1', {
      completedCount: 2,
      currentProjectId: 'proj-3',
      currentProjectName: 'Worker',
    });
    expect(taskRegistry.snapshot().groupActions[0]?.completedCount).toBe(2);

    taskRegistry.endGroupAction('grp-1');
    expect(taskRegistry.snapshot().groupActions).toHaveLength(0);
  });
});

describe('cleanLogLine terminal normalization', () => {
  it('collapses carriage-return progress overwrites and strips ANSI codes', () => {
    const raw = '\u001B[32mDownloading 10%\rDownloading 55%\rDownloading 100%\u001B[0m\r';
    expect(cleanLogLine(raw)).toBe('Downloading 100%');
  });
});
