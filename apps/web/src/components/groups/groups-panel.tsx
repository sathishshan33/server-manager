import * as React from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  FolderKanban,
  GripVertical,
  Loader2,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Square,
  Trash2,
} from 'lucide-react';
import type { ProjectDto, ProjectGroupDto } from '@server-manager/shared';
import { GroupRunnerSelectDialog } from '@/components/groups/group-runner-select-dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import {
  useCreateProjectGroup,
  useDeleteProjectGroup,
  useGroupLifecycleAction,
  useProjectGroups,
  useReorderProjectGroups,
  useUpdateProjectGroup,
} from '@/hooks/use-groups';
import { useActiveTasks, useProjects } from '@/hooks/use-queries';
import { cn, formatBytes, formatCpu } from '@/lib/utils';

function swapAt(ids: string[], index: number, delta: -1 | 1): string[] {
  const next = [...ids];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  const a = next[index];
  const b = next[target];
  if (a === undefined || b === undefined) return next;
  next[index] = b;
  next[target] = a;
  return next;
}

export function GroupsPanel() {
  const groupsQuery = useProjectGroups();
  const projectsQuery = useProjects();
  const activeTasks = useActiveTasks();
  const createMutation = useCreateProjectGroup();
  const updateMutation = useUpdateProjectGroup();
  const deleteMutation = useDeleteProjectGroup();
  const lifecycleMutation = useGroupLifecycleAction();
  const reorderGroupsMutation = useReorderProjectGroups();

  const [draggingId, setDraggingId] = React.useState<string | null>(null);
  const [dropTarget, setDropTarget] = React.useState<{
    id: string;
    edge: 'before' | 'after';
  } | null>(null);

  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingGroup, setEditingGroup] = React.useState<ProjectGroupDto | null>(null);
  const [formName, setFormName] = React.useState('');
  const [formDescription, setFormDescription] = React.useState('');
  const [formProjectIds, setFormProjectIds] = React.useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = React.useState<ProjectGroupDto | null>(null);
  const [runnerDialogState, setRunnerDialogState] = React.useState<{
    group: ProjectGroupDto;
    projects: ProjectDto[];
    action: 'start' | 'restart';
  } | null>(null);

  const projectsById = React.useMemo(() => {
    const map = new Map<string, ProjectDto>();
    for (const p of projectsQuery.data ?? []) map.set(p.id, p);
    return map;
  }, [projectsQuery.data]);

  const allProjects = projectsQuery.data ?? [];

  const openCreateModal = () => {
    setEditingGroup(null);
    setFormName('');
    setFormDescription('');
    setFormProjectIds([]);
    setModalOpen(true);
  };

  const openEditModal = (group: ProjectGroupDto) => {
    setEditingGroup(group);
    setFormName(group.name);
    setFormDescription(group.description ?? '');
    setFormProjectIds(group.projectIds.filter((id) => projectsById.has(id)));
    setModalOpen(true);
  };

  const toggleProjectInForm = (projectId: string) => {
    setFormProjectIds((current) =>
      current.includes(projectId)
        ? current.filter((id) => id !== projectId)
        : [...current, projectId],
    );
  };

  const handleSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      name: formName.trim(),
      description: formDescription.trim() || null,
      projectIds: formProjectIds,
    };
    if (editingGroup) {
      await updateMutation.mutateAsync({ id: editingGroup.id, payload });
    } else {
      await createMutation.mutateAsync(payload);
    }
    setModalOpen(false);
    setEditingGroup(null);
  };

  const handleGroupAction = (group: ProjectGroupDto, action: 'start' | 'restart') => {
    const members = group.projectIds
      .map((id) => projectsById.get(id))
      .filter((p): p is ProjectDto => Boolean(p));
    const hasMultiRunner = members.some((p) => (p.runners?.length ?? 0) > 1);
    if (hasMultiRunner) {
      setRunnerDialogState({ group, projects: members, action });
    } else {
      lifecycleMutation.mutate({ id: group.id, action });
    }
  };

  const anyMutating =
    createMutation.isPending ||
    updateMutation.isPending ||
    deleteMutation.isPending ||
    lifecycleMutation.isPending ||
    reorderGroupsMutation.isPending;

  const activeGroupById = React.useMemo(() => {
    const map = new Map<
      string,
      NonNullable<typeof activeTasks.data>['groupActions'][number]
    >();
    for (const item of activeTasks.data?.groupActions ?? []) {
      map.set(item.groupId, item);
    }
    return map;
  }, [activeTasks.data?.groupActions]);

  const resetDrag = React.useCallback(() => {
    setDraggingId(null);
    setDropTarget(null);
  }, []);

  if (groupsQuery.isPending) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-12" />
        <Skeleton className="h-56" />
      </div>
    );
  }

  const groups = groupsQuery.data ?? [];
  const groupIds = groups.map((g) => g.id);

  const startDrag = (event: React.DragEvent, id: string) => {
    if (reorderGroupsMutation.isPending) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', id);
    setDraggingId(id);
    setDropTarget(null);
  };

  const dragOver = (event: React.DragEvent, id: string) => {
    if (reorderGroupsMutation.isPending || !draggingId || draggingId === id) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    const edge: 'before' | 'after' =
      event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setDropTarget((current) =>
      current?.id === id && current.edge === edge ? current : { id, edge },
    );
  };

  const drop = (event: React.DragEvent, id: string) => {
    event.preventDefault();
    if (reorderGroupsMutation.isPending || !draggingId || draggingId === id) {
      resetDrag();
      return;
    }
    const edge = dropTarget?.id === id ? dropTarget.edge : 'before';
    const next = groupIds.filter((gid) => gid !== draggingId);
    const targetIndex = next.indexOf(id);
    if (targetIndex < 0) {
      resetDrag();
      return;
    }
    next.splice(edge === 'after' ? targetIndex + 1 : targetIndex, 0, draggingId);
    reorderGroupsMutation.mutate(next);
    resetDrag();
  };

  const moveBy = (id: string, delta: -1 | 1) => {
    if (reorderGroupsMutation.isPending) return;
    const from = groupIds.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= groupIds.length) return;
    const next = [...groupIds];
    next.splice(from, 1);
    next.splice(to, 0, id);
    reorderGroupsMutation.mutate(next);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-panel/60 px-4 py-3">
        <div>
          <div className="text-xs font-medium text-ink">Project Groups</div>
          <p className="text-[11px] text-subtle">
            Click a group row or Edit to inspect and arrange its project execution order.
          </p>
        </div>
        <Button size="sm" onClick={openCreateModal}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          New group
        </Button>
      </div>

      {groups.length === 0 ? (
        <div className="rounded-lg border border-line bg-panel/50">
          <EmptyState
            icon={FolderKanban}
            title="No project groups yet"
            description="Group related services together to start, stop, or restart them in a defined order."
            action={
              <Button size="sm" onClick={openCreateModal}>
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                Create group
              </Button>
            }
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-line bg-panel/70">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-2.5">
            <div className="flex items-center gap-1.5 text-[10px] text-subtle">
              <GripVertical className="h-3 w-3" />
              Drag rows (or use ↑ / ↓) to reorder groups.
            </div>
            <span className="font-mono text-[9px] text-subtle" aria-live="polite">
              {reorderGroupsMutation.isPending ? 'Saving order…' : ''}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1000px] table-fixed border-collapse text-left">
              <thead>
                <tr className="border-b border-line font-mono text-[9.5px] uppercase tracking-[0.08em] text-subtle">
                  <th className="w-[104px] whitespace-nowrap px-3 py-2.5 font-medium">Order</th>
                  <th className="w-[240px] whitespace-nowrap px-3 py-2.5 font-medium">Group</th>
                  <th className="w-[120px] whitespace-nowrap px-3 py-2.5 font-medium">Projects</th>
                  <th className="w-[100px] whitespace-nowrap px-3 py-2.5 font-medium">Status</th>
                  <th className="w-[90px] whitespace-nowrap px-3 py-2.5 font-medium">Total CPU</th>
                  <th className="w-[96px] whitespace-nowrap px-3 py-2.5 font-medium">Total RAM</th>
                  <th className="w-[96px] whitespace-nowrap px-3 py-2.5 font-medium">Total Disk</th>
                  <th className="w-[240px] whitespace-nowrap px-3 py-2.5 text-right font-medium">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group, visibleIndex) => {
                  const members = group.projectIds
                    .map((id) => projectsById.get(id))
                    .filter((p): p is ProjectDto => Boolean(p));
                  const runningCount = members.filter((p) =>
                    ['running', 'starting', 'stopping'].includes(p.runtime.status),
                  ).length;
                  const totalCpu = members.reduce(
                    (sum, p) => sum + (p.runtime.cpuPercent ?? 0),
                    0,
                  );
                  const totalMemory = members.reduce(
                    (sum, p) => sum + (p.runtime.memoryBytes ?? 0),
                    0,
                  );
                  const hasDiskMeasurement = members.some((p) => p.runtime.diskBytes !== null);
                  const totalDisk = members.reduce(
                    (sum, p) => sum + (p.runtime.diskBytes ?? 0),
                    0,
                  );

                  const indicator = dropTarget?.id === group.id ? dropTarget.edge : null;
                  const indicatorClass =
                    indicator === 'before'
                      ? 'border-t-2 border-t-accent'
                      : indicator === 'after'
                        ? 'border-b-2 border-b-accent'
                        : '';

                  const activeGroupTask = activeGroupById.get(group.id);
                  const rowBusy = anyMutating || Boolean(activeGroupTask);

                  const statusLabel = activeGroupTask
                    ? `${
                        activeGroupTask.action === 'start'
                          ? 'Starting'
                          : activeGroupTask.action === 'stop'
                            ? 'Stopping'
                            : 'Restarting'
                      } (${activeGroupTask.completedCount}/${activeGroupTask.totalCount})`
                    : members.length === 0
                      ? 'Empty'
                      : runningCount === members.length
                        ? 'Running'
                        : runningCount > 0
                          ? 'Partial'
                          : 'Stopped';

                  const statusTone = activeGroupTask
                    ? 'border-warning/30 bg-warning/10 text-warning'
                    : members.length === 0
                      ? 'border-line bg-white/[0.04] text-subtle'
                      : runningCount === members.length
                        ? 'border-success/30 bg-success/10 text-success'
                        : runningCount > 0
                          ? 'border-warning/30 bg-warning/10 text-warning'
                          : 'border-line bg-white/[0.04] text-muted';

                  return (
                    <tr
                      key={group.id}
                      onClick={() => openEditModal(group)}
                      onDragOver={(event) => dragOver(event, group.id)}
                      onDrop={(event) => drop(event, group.id)}
                      className={cn(
                        'table-row-hover cursor-pointer border-b border-line/50 last:border-b-0',
                        draggingId === group.id && 'opacity-40',
                        indicator === 'before' && 'bg-accent/[0.045]',
                        indicator === 'after' && 'bg-accent/[0.045]',
                      )}
                    >
                      <td
                        onClick={(event) => event.stopPropagation()}
                        className={cn('px-3 py-2.5', indicatorClass)}
                      >
                        <div className="flex items-center gap-0.5">
                          <span
                            role="button"
                            tabIndex={0}
                            draggable={!reorderGroupsMutation.isPending}
                            aria-label={`Reorder ${group.name}. Drag, or focus and press arrow up or down.`}
                            title="Drag to reorder, or use ↑ / ↓"
                            onDragStart={(event) => startDrag(event, group.id)}
                            onDragEnd={resetDrag}
                            onKeyDown={(event) => {
                              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                              event.preventDefault();
                              event.stopPropagation();
                              moveBy(group.id, event.key === 'ArrowUp' ? -1 : 1);
                            }}
                            className={cn(
                              'grid h-6 w-5 place-items-center rounded text-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60',
                              reorderGroupsMutation.isPending
                                ? 'cursor-not-allowed opacity-40'
                                : 'cursor-grab hover:bg-white/[0.06] hover:text-muted active:cursor-grabbing',
                            )}
                          >
                            <GripVertical className="h-3.5 w-3.5" />
                          </span>
                          <span className="w-4 text-center font-mono text-[9px] text-subtle/80">
                            {(visibleIndex + 1).toString().padStart(2, '0')}
                          </span>
                          <button
                            type="button"
                            aria-label={`Move ${group.name} up`}
                            disabled={reorderGroupsMutation.isPending || visibleIndex === 0}
                            onClick={() => moveBy(group.id, -1)}
                            className="grid h-6 w-5 place-items-center rounded text-subtle/70 transition-colors hover:bg-white/[0.06] hover:text-muted disabled:pointer-events-none disabled:opacity-25"
                          >
                            <ChevronUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Move ${group.name} down`}
                            disabled={
                              reorderGroupsMutation.isPending || visibleIndex === groupIds.length - 1
                            }
                            onClick={() => moveBy(group.id, 1)}
                            className="grid h-6 w-5 place-items-center rounded text-subtle/70 transition-colors hover:bg-white/[0.06] hover:text-muted disabled:pointer-events-none disabled:opacity-25"
                          >
                            <ChevronDown className="h-3 w-3" />
                          </button>
                        </div>
                      </td>

                      <td className={cn('px-3 py-2.5', indicatorClass)}>
                        <div className="flex min-w-0 items-center gap-2.5">
                          <div className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-line bg-elevated font-mono text-[9px] font-medium uppercase text-muted">
                            {group.name.slice(0, 2)}
                          </div>
                          <div className="min-w-0">
                            <div className="truncate text-[12px] font-medium text-ink">
                              {group.name}
                            </div>
                            {group.description ? (
                              <div className="mt-0.5 truncate text-[9.5px] text-subtle">
                                {group.description}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </td>

                      <td className={cn('px-3 py-2.5 font-mono text-[11px] text-muted', indicatorClass)}>
                        {runningCount} / {members.length} running
                      </td>

                      <td className={cn('px-3 py-2.5', indicatorClass)}>
                        <Badge className={cn('inline-flex items-center gap-1', statusTone)}>
                          {activeGroupTask ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                          {statusLabel}
                        </Badge>
                      </td>

                      <td className={cn('px-3 py-2.5 font-mono text-[11px] text-ink', indicatorClass)}>
                        {formatCpu(Math.round(totalCpu * 10) / 10)}
                      </td>

                      <td className={cn('px-3 py-2.5 font-mono text-[11px] text-ink', indicatorClass)}>
                        {formatBytes(totalMemory)}
                      </td>

                      <td className={cn('px-3 py-2.5 font-mono text-[11px] text-ink', indicatorClass)}>
                        {hasDiskMeasurement ? formatBytes(totalDisk) : '-'}
                      </td>

                      <td
                        className={cn('px-3 py-2.5 text-right', indicatorClass)}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-[11px] text-success hover:text-success"
                            disabled={rowBusy || members.length === 0}
                            onClick={() => handleGroupAction(group, 'start')}
                            title="Start all in order"
                          >
                            <Play className="mr-1 h-3 w-3" />
                            Start
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-[11px]"
                            disabled={rowBusy || members.length === 0}
                            onClick={() => handleGroupAction(group, 'restart')}
                            title="Restart all in order"
                          >
                            <RotateCw className="mr-1 h-3 w-3" />
                            Restart
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-[11px] text-danger hover:text-danger"
                            disabled={rowBusy || members.length === 0}
                            onClick={() =>
                              lifecycleMutation.mutate({ id: group.id, action: 'stop' })
                            }
                            title="Stop all in order"
                          >
                            <Square className="mr-1 h-3 w-3" />
                            Stop
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-subtle hover:text-ink"
                            disabled={rowBusy}
                            onClick={() => openEditModal(group)}
                            title="Edit group"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-subtle hover:text-danger"
                            disabled={rowBusy}
                            onClick={() => setDeleteTarget(group)}
                            title="Delete group"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create / Edit Group Dialog */}
      <Dialog
        open={modalOpen}
        onOpenChange={(open) => {
          setModalOpen(open);
          if (!open) setEditingGroup(null);
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {editingGroup ? `Edit Group: ${editingGroup.name}` : 'New Project Group'}
            </DialogTitle>
            <DialogDescription>
              Select projects and arrange their execution order. Group Start, Stop, and Restart run sequentially from #1 down.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveModal}>
            <div className="max-h-[70vh] space-y-4 overflow-y-auto px-5 py-4">
              <div className="space-y-1.5">
                <Label htmlFor="group-name" className="text-xs">
                  Group name
                </Label>
                <Input
                  id="group-name"
                  required
                  minLength={2}
                  maxLength={80}
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="e.g. Core Stack"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="group-desc" className="text-xs">
                  Description (optional)
                </Label>
                <Textarea
                  id="group-desc"
                  rows={2}
                  maxLength={500}
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder="Database, API, and frontend services"
                />
              </div>

              <div className="space-y-2">
                <Label className="text-xs">Projects in Group ({formProjectIds.length})</Label>
                {formProjectIds.length === 0 ? (
                  <div className="rounded-md border border-line bg-[#0a0c0f] px-3 py-3 text-xs text-subtle">
                    No projects selected yet. Pick projects below to add them.
                  </div>
                ) : (
                  <div className="space-y-1.5 rounded-md border border-line bg-[#0a0c0f] p-2">
                    {formProjectIds.map((pid, idx) => {
                      const p = projectsById.get(pid);
                      if (!p) return null;
                      return (
                        <div
                          key={pid}
                          className="flex items-center justify-between gap-2 rounded bg-white/[0.03] px-2.5 py-1.5 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[10px] text-subtle">#{idx + 1}</span>
                            <span className="font-medium text-ink">{p.name}</span>
                            <span className="font-mono text-[10px] text-subtle">
                              {formatCpu(p.runtime.cpuPercent)} · {formatBytes(p.runtime.memoryBytes)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-subtle hover:text-ink"
                              disabled={idx === 0}
                              onClick={() => setFormProjectIds((cur) => swapAt(cur, idx, -1))}
                            >
                              <ArrowUp className="h-3 w-3" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-subtle hover:text-ink"
                              disabled={idx === formProjectIds.length - 1}
                              onClick={() => setFormProjectIds((cur) => swapAt(cur, idx, 1))}
                            >
                              <ArrowDown className="h-3 w-3" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-subtle hover:text-danger"
                              onClick={() => toggleProjectInForm(pid)}
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <Label className="text-xs">Available Projects</Label>
                <div className="grid max-h-44 gap-1.5 overflow-y-auto rounded-md border border-line bg-[#0a0c0f] p-2 sm:grid-cols-2">
                  {allProjects.map((p) => {
                    const selected = formProjectIds.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => toggleProjectInForm(p.id)}
                        className={
                          selected
                            ? 'flex items-center justify-between rounded border border-accent/40 bg-accent/10 px-2.5 py-1.5 text-left text-xs text-ink'
                            : 'flex items-center justify-between rounded border border-line/70 bg-white/[0.02] px-2.5 py-1.5 text-left text-xs text-muted hover:bg-white/[0.05]'
                        }
                      >
                        <span className="truncate">{p.name}</span>
                        <span className="font-mono text-[10px] text-subtle">
                          {selected ? 'Added' : '+ Add'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={createMutation.isPending || updateMutation.isPending}
              >
                {editingGroup ? 'Save Group' : 'Create Group'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Group confirmation */}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete group &quot;{deleteTarget?.name}&quot;?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the group only. Your projects and their running processes will not be deleted or stopped.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleteTarget) deleteMutation.mutate(deleteTarget.id);
                setDeleteTarget(null);
              }}
              className="bg-danger text-white hover:bg-danger/90"
            >
              Delete Group
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {runnerDialogState ? (
        <GroupRunnerSelectDialog
          group={runnerDialogState.group}
          projects={runnerDialogState.projects}
          action={runnerDialogState.action}
          open={true}
          isPending={lifecycleMutation.isPending}
          onOpenChange={(open) => {
            if (!open) setRunnerDialogState(null);
          }}
          onConfirm={(runnerSelections) => {
            lifecycleMutation.mutate({
              id: runnerDialogState.group.id,
              action: runnerDialogState.action,
              runnerSelections,
            });
          }}
        />
      ) : null}
    </div>
  );
}
