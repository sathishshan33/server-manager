import type {
  ProjectDto,
  ProjectGroupActionItemResult,
  ProjectGroupActionResult,
  ProjectGroupDto,
  ProjectGroupInput,
} from '@server-manager/shared';
import { newId } from '../../lib/crypto.js';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { taskRegistry } from '../../lib/task-registry.js';
import { listProjectRows } from '../projects/projects.repository.js';
import type { ProjectsService } from '../projects/projects.service.js';
import {
  deleteGroupRow,
  findGroupByName,
  findGroupRow,
  insertGroupWithMembers,
  listGroupRows,
  nextGroupSortOrder,
  reorderGroupMemberRows,
  reorderGroupRows,
  updateGroupWithMembers,
  type GroupWithMembers,
} from './groups.repository.js';

function validateGroupName(raw: string): string {
  const name = raw.trim();
  if (name.length < 2 || name.length > 80) {
    throw new ValidationError('Group name must be between 2 and 80 characters');
  }
  return name;
}

export class GroupsService {
  constructor(private readonly projectsService: ProjectsService) {}

  private toDto(entry: GroupWithMembers): ProjectGroupDto {
    return {
      id: entry.group.id,
      name: entry.group.name,
      description: entry.group.description ?? null,
      projectIds: entry.members.map((m) => m.projectId),
      sortOrder: entry.group.sortOrder,
      createdAt: entry.group.createdAt.toISOString(),
      updatedAt: entry.group.updatedAt.toISOString(),
    };
  }

  private async validateProjectIds(projectIds: string[]): Promise<string[]> {
    if (new Set(projectIds).size !== projectIds.length) {
      throw new ValidationError('Group contains duplicate projects');
    }
    if (projectIds.length === 0) return [];
    const rows = await listProjectRows();
    const known = new Set(rows.map((r) => r.id));
    for (const id of projectIds) {
      if (!known.has(id)) {
        throw new ValidationError(`Referenced project ${id} does not exist`);
      }
    }
    return projectIds;
  }

  async list(): Promise<ProjectGroupDto[]> {
    const rows = await listGroupRows();
    return rows.map((r) => this.toDto(r));
  }

  async get(id: string): Promise<ProjectGroupDto> {
    const row = await findGroupRow(id);
    if (!row) throw new NotFoundError('Project group not found');
    return this.toDto(row);
  }

  async create(input: ProjectGroupInput): Promise<ProjectGroupDto> {
    const name = validateGroupName(input.name);
    if (await findGroupByName(name)) {
      throw new ConflictError(`A group named "${name}" already exists`);
    }
    const projectIds = await this.validateProjectIds(input.projectIds);
    const id = newId();
    const description = input.description?.trim() || null;

    const sortOrder = await nextGroupSortOrder();
    await insertGroupWithMembers({ id, name, description, projectIds, sortOrder });
    return this.get(id);
  }

  /**
   * Persist a complete manual ordering of groups.
   */
  async reorderGroups(ids: string[]): Promise<ProjectGroupDto[]> {
    const rows = await listGroupRows();
    if (ids.length !== rows.length) {
      throw new ConflictError('Group list changed while sorting. Refresh and try again.');
    }
    if (new Set(ids).size !== ids.length) {
      throw new ValidationError('Group order contains duplicate entries');
    }
    const knownIds = new Set(rows.map((entry) => entry.group.id));
    if (ids.some((id) => !knownIds.has(id))) {
      throw new ValidationError('Group order contains an unknown group');
    }
    await reorderGroupRows(ids);
    return this.list();
  }

  async update(id: string, input: Partial<ProjectGroupInput>): Promise<ProjectGroupDto> {
    const existing = await findGroupRow(id);
    if (!existing) throw new NotFoundError('Project group not found');

    let name: string | undefined;
    if (input.name !== undefined) {
      name = validateGroupName(input.name);
      const dup = await findGroupByName(name);
      if (dup && dup.id !== id) {
        throw new ConflictError(`A group named "${name}" already exists`);
      }
    }

    const description =
      input.description !== undefined ? input.description?.trim() || null : undefined;

    const projectIds =
      input.projectIds !== undefined
        ? await this.validateProjectIds(input.projectIds)
        : undefined;

    await updateGroupWithMembers({ id, name, description, projectIds });
    return this.get(id);
  }

  async reorder(id: string, projectIds: string[]): Promise<ProjectGroupDto> {
    const existing = await findGroupRow(id);
    if (!existing) throw new NotFoundError('Project group not found');

    const existingIds = existing.members.map((m) => m.projectId);
    if (projectIds.length !== existingIds.length) {
      throw new ConflictError('Group project list changed while sorting. Refresh and try again.');
    }
    if (new Set(projectIds).size !== projectIds.length) {
      throw new ValidationError('Group project order contains duplicate entries');
    }
    const known = new Set(existingIds);
    if (projectIds.some((pid) => !known.has(pid))) {
      throw new ValidationError('Group project order contains a project not in this group');
    }

    await reorderGroupMemberRows(id, projectIds);
    return this.get(id);
  }

  async delete(id: string): Promise<void> {
    const existing = await findGroupRow(id);
    if (!existing) throw new NotFoundError('Project group not found');
    await deleteGroupRow(id);
  }

  async runLifecycleAction(
    id: string,
    action: 'start' | 'stop' | 'restart',
    onProjectUpdate?: (project: ProjectDto) => void,
    runnerSelections?: Record<string, string[]>,
  ): Promise<ProjectGroupActionResult> {
    const group = await this.get(id);
    if (group.projectIds.length === 0) {
      throw new AppError('This group has no projects', {
        statusCode: 400,
        code: 'empty_group',
      });
    }

    const results: ProjectGroupActionItemResult[] = [];
    taskRegistry.beginGroupAction({
      groupId: group.id,
      groupName: group.name,
      action,
      totalCount: group.projectIds.length,
    });

    try {
      // Execute sequentially in the exact arranged order of the group
      for (const [index, projectId] of group.projectIds.entries()) {
        let projectName = projectId;
        try {
          const current = await this.projectsService.get(projectId);
          projectName = current.name;
          taskRegistry.updateGroupAction(group.id, {
            completedCount: index,
            currentProjectId: projectId,
            currentProjectName: projectName,
          });
          const selectedRunnerIds = runnerSelections?.[projectId];
          let updated: ProjectDto;
          let failedRunners: string[] = [];

          if (action === 'start') {
            const outcome = await this.projectsService.start(projectId, selectedRunnerIds);
            updated = outcome.project;
            failedRunners = outcome.results
              .filter((r) => r.status === 'error')
              .map((r) => `${r.label}: ${r.error ?? 'failed'}`);
          } else if (action === 'stop') {
            updated = await this.projectsService.stop(projectId, selectedRunnerIds);
          } else {
            const outcome = await this.projectsService.restart(projectId, selectedRunnerIds);
            updated = outcome.project;
            failedRunners = outcome.results
              .filter((r) => r.status === 'error')
              .map((r) => `${r.label}: ${r.error ?? 'failed'}`);
          }

          onProjectUpdate?.(updated);
          if (failedRunners.length > 0) {
            results.push({
              projectId,
              projectName: updated.name,
              status: 'error',
              error: failedRunners.join('; '),
            });
          } else {
            results.push({ projectId, projectName: updated.name, status: 'ok' });
          }
        } catch (err) {
          results.push({
            projectId,
            projectName,
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } finally {
      taskRegistry.endGroupAction(group.id);
    }

    return {
      groupId: group.id,
      groupName: group.name,
      action,
      results,
    };
  }
}
