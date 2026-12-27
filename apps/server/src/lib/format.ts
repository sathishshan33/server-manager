import type { DeploymentDto, DeploymentStatus } from '@server-manager/shared';
import type { DeploymentRow } from '../db/schema.js';

export function toDeploymentDto(
  row: DeploymentRow,
  projectName?: string | null,
  includeLogs = false,
): DeploymentDto {
  const completed = row.completedAt;
  return {
    id: row.id,
    projectId: row.projectId,
    ...(projectName ? { projectName } : {}),
    commitHash: row.commitHash,
    commitMessage: row.commitMessage,
    branch: row.branch,
    status: row.status as DeploymentStatus,
    trigger: row.trigger,
    error: row.error,
    startedAt: row.startedAt.toISOString(),
    completedAt: completed ? completed.toISOString() : null,
    durationMs: completed ? completed.getTime() - row.startedAt.getTime() : null,
    ...(includeLogs ? { logs: row.deploymentLogs ?? '' } : {}),
  };
}
