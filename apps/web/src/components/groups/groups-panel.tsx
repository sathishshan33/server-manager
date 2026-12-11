import * as React from 'react';
import {
  ArrowDown,
  ArrowUp,
  FolderKanban,
  Pencil,
  Play,
  Plus,
  RotateCw,
  Square,
  Trash2,
} from 'lucide-react';
import type { ProjectDto, ProjectGroupDto } from '@server-manager/shared';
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
  useUpdateProjectGroup,
} from '@/hooks/use-groups';
import { useProjects } from '@/hooks/use-queries';
import { formatBytes, formatCpu } from '@/lib/utils';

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
  const createMutation = useCreateProjectGroup();
  const updateMutation = useUpdateProjectGroup();
  const deleteMutation = useDeleteProjectGroup();
  const lifecycleMutation = useGroupLifecycleAction();

  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingGroup, setEditingGroup] = React.useState<ProjectGroupDto | null>(null);
  const [formName, setFormName] = React.useState('');
  const [formDescription, setFormDescription] = React.useState('');
  const [formProjectIds, setFormProjectIds] = React.useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = React.useState<ProjectGroupDto | null>(null);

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

  const anyMutating =
    createMutation.isPending ||
    updateMutation.isPending ||
    deleteMutation.isPending ||
    lifecycleMutation.isPending;

  if (groupsQuery.isPending) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-12" />
        <Skeleton className="h-56" />
      </div>
    );
  }

  const groups = groupsQuery.data ?? [];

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
          <div className="overflow-x-auto">
            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="border-b border-line font-mono text-[9.5px] uppercase tracking-[0.08em] text-subtle">
                  <th className="w-[260px] whitespace-nowrap px-3 py-2.5 font-medium">Group</th>
                  <th className="w-[120px] whitespace-nowrap px-3 py-2.5 font-medium">Projects</th>
                  <th className="w-[110px] whitespace-nowrap px-3 py-2.5 font-medium">Status</th>
                  <th className="w-[90px] whitespace-nowrap px-3 py-2.5 font-medium">Total CPU</th>
                  <th className="w-[100px] whitespace-nowrap px-3 py-2.5 font-medium">Total RAM</th>
                  <th className="w-[240px] whitespace-nowrap px-3 py-2.5 text-right font-medium">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => {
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

                  const statusLabel =
                    members.length === 0
                      ? 'Empty'
                      : runningCount === members.length
                        ? 'Running'
                        : runningCount > 0
                          ? 'Partial'
                          : 'Stopped';

                  const statusTone =
                    members.length === 0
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
                      className="table-row-hover cursor-pointer border-b border-line/50 last:border-b-0"
                    >
                      <td className="px-3 py-2.5">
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

                      <td className="px-3 py-2.5 font-mono text-[11px] text-muted">
                        {runningCount} / {members.length} running
                      </td>

                      <td className="px-3 py-2.5">
                        <Badge className={statusTone}>{statusLabel}</Badge>
                      </td>

                      <td className="px-3 py-2.5 font-mono text-[11px] text-ink">
                        {formatCpu(Math.round(totalCpu * 10) / 10)}
                      </td>

                      <td className="px-3 py-2.5 font-mono text-[11px] text-ink">
                        {formatBytes(totalMemory)}
                      </td>

                      <td
                        className="px-3 py-2.5 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-[11px] text-success hover:text-success"
                            disabled={anyMutating || members.length === 0}
                            onClick={() =>
                              lifecycleMutation.mutate({ id: group.id, action: 'start' })
                            }
                            title="Start all in order"
                          >
                            <Play className="mr-1 h-3 w-3" />
                            Start
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-[11px]"
                            disabled={anyMutating || members.length === 0}
                            onClick={() =>
                              lifecycleMutation.mutate({ id: group.id, action: 'restart' })
                            }
                            title="Restart all in order"
                          >
                            <RotateCw className="mr-1 h-3 w-3" />
                            Restart
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-[11px] text-danger hover:text-danger"
                            disabled={anyMutating || members.length === 0}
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
                            disabled={anyMutating}
                            onClick={() => openEditModal(group)}
                            title="Edit group"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-subtle hover:text-danger"
                            disabled={anyMutating}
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
    </div>
  );
}
