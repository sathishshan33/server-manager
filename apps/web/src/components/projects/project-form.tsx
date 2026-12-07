import * as React from 'react';
import {
  ChevronDown,
  ChevronUp,
  FolderOpen,
  GitBranch,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  GitBranch as GitBranchType,
  ProjectCreateInput,
  ProjectDto,
  ProjectExecutionInput,
  ProjectSourceType,
  RestartPolicy,
} from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SectionCard } from '@/components/projects/section-card';
import { DirectoryPicker } from '@/components/projects/directory-picker';
import { ExecutionDirectoryPicker } from '@/components/projects/execution-directory-picker';
import { useCreateProject } from '@/hooks/use-project-actions';
import { cn } from '@/lib/utils';

type EnvRow = { key: string; value: string };

interface ExecutionRow {
  id: string;
  label: string;
  command: string;
  workingDirectory: string;
  runner: boolean;
}

interface ProjectFormValue {
  name: string;
  sourceType: ProjectSourceType;
  repositoryUrl: string;
  branch: string;
  installDirectory: string;
  executions: ExecutionRow[];
  port: string;
  environmentVariables: Record<string, string>;
  restartPolicy: RestartPolicy;
  maxRestarts: number;
  restartDelayMs: number;
  stopTimeoutMs: number;
}

let executionIdCounter = 0;

function newExecutionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  executionIdCounter += 1;
  return `execution-${Date.now()}-${executionIdCounter}`;
}

function projectToValue(project?: ProjectDto): ProjectFormValue {
  return {
    name: project?.name ?? '',
    sourceType: project?.sourceType ?? 'git',
    repositoryUrl: project?.repositoryUrl ?? '',
    branch: project?.branch ?? 'main',
    installDirectory: project?.installDirectory ?? '',
    executions: project
      ? project.executions.map((execution) => ({
          ...execution,
          workingDirectory: execution.workingDirectory ?? '',
        }))
      : [],
    port: project?.port ? String(project.port) : '',
    environmentVariables: project?.environmentVariables ?? {},
    restartPolicy: project?.restartPolicy ?? 'on-failure',
    maxRestarts: project?.maxRestarts ?? 5,
    restartDelayMs: project?.restartDelayMs ?? 2000,
    stopTimeoutMs: project?.stopTimeoutMs ?? 10000,
  };
}

export function ProjectForm({
  project,
  branchOptions = [],
  submitLabel,
  onSubmit,
  onCancel,
  isSubmitting,
  className,
}: {
  project?: ProjectDto;
  branchOptions?: GitBranchType[];
  submitLabel?: string;
  onSubmit: (input: ProjectCreateInput) => Promise<void> | void;
  onCancel?: () => void;
  isSubmitting?: boolean;
  className?: string;
}) {
  const initial = React.useMemo(() => projectToValue(project), [project]);
  const [values, setValues] = React.useState<ProjectFormValue>(initial);
  const [envRows, setEnvRows] = React.useState<EnvRow[]>(() =>
    Object.entries(initial.environmentVariables).map(([key, value]) => ({ key, value })),
  );
  const [error, setError] = React.useState<string | null>(null);

  const update = <K extends keyof ProjectFormValue>(key: K, value: ProjectFormValue[K]) => {
    setValues((current) => ({ ...current, [key]: value }));
  };

  const updateExecution = (index: number, patch: Partial<ExecutionRow>) => {
    setValues((current) => ({
      ...current,
      executions: current.executions.map((execution, entryIndex) =>
        entryIndex === index ? { ...execution, ...patch } : execution,
      ),
    }));
  };

  const setRunner = (index: number) => {
    setValues((current) => ({
      ...current,
      executions: current.executions.map((execution, entryIndex) => ({
        ...execution,
        runner: entryIndex === index,
      })),
    }));
  };

  const addExecution = () => {
    setValues((current) => {
      const execution: ExecutionRow = {
        id: newExecutionId(),
        label: '',
        command: '',
        workingDirectory: '',
        runner: current.executions.length === 0,
      };
      return { ...current, executions: [...current.executions, execution] };
    });
  };

  const removeExecution = (index: number) => {
    setValues((current) => {
      const executions = current.executions.filter((_, entryIndex) => entryIndex !== index);
      const first = executions[0];
      if (first && !executions.some((execution) => execution.runner)) {
        executions[0] = { ...first, runner: true };
      }
      return { ...current, executions };
    });
  };

  const moveExecution = (index: number, delta: -1 | 1) => {
    setValues((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.executions.length) return current;
      const executions = [...current.executions];
      const [execution] = executions.splice(index, 1);
      if (!execution) return current;
      executions.splice(target, 0, execution);
      return { ...current, executions };
    });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!values.name.trim()) return setError('Project name is required.');
    if (values.sourceType === 'git' && !values.repositoryUrl.trim()) {
      return setError('Git repository URL is required for Git projects.');
    }
    if (values.sourceType === 'local' && !values.installDirectory.trim()) {
      return setError('Local project directory is required.');
    }
    if (project && !values.installDirectory.trim()) {
      return setError('Installation directory is required.');
    }
    if (values.executions.length === 0) {
      return setError('Add at least one execution.');
    }
    if (values.executions.some((execution) => !execution.command.trim())) {
      return setError('Every execution needs a command.');
    }
    if (values.executions.filter((execution) => execution.runner).length !== 1) {
      return setError('Mark exactly one execution as the runner.');
    }
    const environmentVariables: Record<string, string> = {};
    for (const row of envRows) {
      const key = row.key.trim();
      if (!key) continue;
      environmentVariables[key] = row.value;
    }
    const port = values.port.trim() ? Number(values.port) : null;
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      return setError('Port must be an integer between 1 and 65535.');
    }
    const executions: ProjectExecutionInput[] = values.executions.map((execution) => ({
      id: execution.id,
      label: execution.label.trim() || undefined,
      command: execution.command.trim(),
      workingDirectory: execution.workingDirectory.trim() || undefined,
      runner: execution.runner,
    }));
    const payload: ProjectCreateInput = {
      name: values.name.trim(),
      ...(project ? {} : { sourceType: values.sourceType }),
      repositoryUrl:
        values.sourceType === 'git' ? values.repositoryUrl.trim() : undefined,
      branch:
        values.sourceType === 'git' ? values.branch.trim() || 'main' : 'local',
      installDirectory: values.installDirectory.trim() || undefined,
      executions,
      environmentVariables,
      port,
      restartPolicy: values.restartPolicy,
      maxRestarts: values.maxRestarts,
      restartDelayMs: values.restartDelayMs,
      stopTimeoutMs: values.stopTimeoutMs,
    };
    try {
      await onSubmit(payload);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not save project.');
    }
  };

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className={cn('space-y-5', className)}>
      <SectionCard
        title="Source & location"
        description={
          values.sourceType === 'git'
            ? 'Git projects clone into SERVER_MANAGER_PROJECTS_ROOT and pull the selected branch on every deploy.'
            : 'Local projects use an existing folder directly. Server-manager runs your executions in it but never clones, fetches, or pulls.'
        }
      >
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              {
                value: 'git' as const,
                title: 'Git repository',
                copy: 'Clone under the projects root and deploy branches.',
                icon: GitBranch,
              },
              {
                value: 'local' as const,
                title: 'Local folder',
                copy: 'Use an existing checkout or any server folder.',
                icon: FolderOpen,
              },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={Boolean(project)}
              onClick={() => update('sourceType', option.value)}
              className={cn(
                'rounded-md border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-70',
                values.sourceType === option.value
                  ? 'border-accent/35 bg-accent/[0.06]'
                  : 'border-line bg-white/[0.015] hover:border-line-strong',
              )}
            >
              <div className="flex items-center gap-2">
                <option.icon
                  className={cn(
                    'h-3.5 w-3.5',
                    values.sourceType === option.value ? 'text-accent' : 'text-subtle',
                  )}
                />
                <span className="text-[11.5px] font-medium text-ink">{option.title}</span>
              </div>
              <p className="mt-1 text-[9.5px] leading-4 text-subtle">{option.copy}</p>
            </button>
          ))}
        </div>
        {project ? (
          <p className="text-[9.5px] text-subtle">
            Source type is fixed after registration. You can change the directory below while the
            application is stopped.
          </p>
        ) : null}

        <Field label="Project name" required>
          <Input
            value={values.name}
            onChange={(event) => update('name', event.target.value)}
            placeholder="My API"
            autoComplete="off"
          />
        </Field>

        {values.sourceType === 'git' ? (
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_170px]">
            <Field label="Git repository" required hint="HTTPS, SSH, or git@host:path">
              <Input
                value={values.repositoryUrl}
                onChange={(event) => update('repositoryUrl', event.target.value)}
                placeholder="https://github.com/user/my-api.git"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="Branch" required>
              <Input
                value={values.branch}
                onChange={(event) => update('branch', event.target.value)}
                placeholder="main"
                list="server-manager-branch-options"
                spellCheck={false}
              />
              <datalist id="server-manager-branch-options">
                {branchOptions.map((branch) => (
                  <option key={branch.name} value={branch.name} />
                ))}
              </datalist>
            </Field>
          </div>
        ) : null}

        <Field
          label={values.sourceType === 'local' ? 'Project directory' : 'Installation directory'}
          required={values.sourceType === 'local' || Boolean(project)}
          hint={
            values.sourceType === 'local'
              ? 'Absolute path to an existing folder'
              : 'Optional — defaults to a new folder named after the repository'
          }
        >
          <DirectoryPicker
            value={values.installDirectory}
            onChange={(value) => update('installDirectory', value)}
            scope={values.sourceType === 'local' ? 'local' : 'git'}
            placeholder={
              values.sourceType === 'local'
                ? '/home/sathishshan/projects/my-api'
                : '$HOME/Server/my-api'
            }
          />
        </Field>
        {values.sourceType === 'git' && !values.installDirectory.trim() ? (
          <p className="rounded-md border border-line/70 bg-white/[0.015] px-3 py-2 text-[10px] leading-5 text-subtle">
            The folder is created inside the server&apos;s projects root on the first deploy.
          </p>
        ) : null}
        {values.sourceType === 'local' ? (
          <p className="rounded-md border border-line/70 bg-white/[0.015] px-3 py-2 text-[10px] leading-5 text-subtle">
            The folder must already exist inside your home directory and be readable by the daemon
            user. Git is optional; existing Git metadata is shown read-only but will not be updated
            automatically.
          </p>
        ) : null}
      </SectionCard>

      <SectionCard title="Executions">
        <div className="space-y-2">
          {values.executions.length === 0 ? (
            <div className="rounded-md border border-dashed border-line px-4 py-5 text-center text-[11.5px] text-subtle">
              No executions configured. Add one and mark it as the runner.
            </div>
          ) : (
            values.executions.map((execution, index) => (
              <div
                key={execution.id}
                className={cn(
                  'rounded-md border p-2.5 transition-colors',
                  execution.runner
                    ? 'border-accent/25 bg-accent/[0.035]'
                    : 'border-line bg-white/[0.012]',
                )}
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                  <div className="flex shrink-0 items-center gap-0.5 sm:pt-0.5">
                    <button
                      type="button"
                      aria-label={`Move execution ${index + 1} up`}
                      disabled={index === 0}
                      onClick={() => moveExecution(index, -1)}
                      className="grid h-6 w-5 place-items-center rounded text-subtle/70 transition-colors hover:bg-white/[0.06] hover:text-muted disabled:pointer-events-none disabled:opacity-25"
                    >
                      <ChevronUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move execution ${index + 1} down`}
                      disabled={index === values.executions.length - 1}
                      onClick={() => moveExecution(index, 1)}
                      className="grid h-6 w-5 place-items-center rounded text-subtle/70 transition-colors hover:bg-white/[0.06] hover:text-muted disabled:pointer-events-none disabled:opacity-25"
                    >
                      <ChevronDown className="h-3 w-3" />
                    </button>
                    <span className="w-5 text-center font-mono text-[9px] text-subtle/80">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </div>
                  <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[140px_minmax(0,1fr)]">
                    <Input
                      aria-label={`Execution ${index + 1} label`}
                      value={execution.label}
                      onChange={(event) => updateExecution(index, { label: event.target.value })}
                      placeholder="Label"
                      className="text-[12px]"
                    />
                    <Input
                      aria-label={`Execution ${index + 1} command`}
                      value={execution.command}
                      onChange={(event) => updateExecution(index, { command: event.target.value })}
                      placeholder="npm run build"
                      spellCheck={false}
                      className="font-mono text-[12px]"
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      aria-pressed={execution.runner}
                      aria-label={
                        execution.runner
                          ? `Execution ${index + 1} is the runner`
                          : `Make execution ${index + 1} the runner`
                      }
                      onClick={() => setRunner(index)}
                      className={cn(
                        'inline-flex h-8 items-center gap-1.5 rounded-[4px] border px-2 text-[10px] font-medium transition-colors',
                        execution.runner
                          ? 'border-accent/40 bg-accent/15 text-accent'
                          : 'border-line text-subtle hover:border-line-strong hover:text-muted',
                      )}
                    >
                      <Play className="h-3 w-3" />
                      Runner
                    </button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      onClick={() => removeExecution(index)}
                      aria-label={`Remove execution ${index + 1}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
                <div className="mt-2 space-y-1 sm:pl-[74px]">
                  <div className="text-[8.5px] uppercase tracking-[0.08em] text-subtle">
                    Working directory
                  </div>
                  <ExecutionDirectoryPicker
                    basePath={values.installDirectory}
                    value={execution.workingDirectory}
                    onChange={(value) =>
                      updateExecution(index, { workingDirectory: value })
                    }
                    scope={values.sourceType === 'local' ? 'local' : 'git'}
                  />
                </div>
              </div>
            ))
          )}
          <Button type="button" variant="outline" size="sm" onClick={addExecution}>
            <Plus className="h-3.5 w-3.5" />
            Add execution
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        title="Environment variables"
        description="Values are encrypted at rest with AES-256-GCM, masked in the API, and redacted from logs."
      >
        <div className="space-y-2">
          {envRows.length === 0 ? (
            <div className="rounded-md border border-dashed border-line px-4 py-5 text-center text-[11.5px] text-subtle">
              No environment variables configured.
            </div>
          ) : (
            envRows.map((row, index) => (
              <div key={index} className="flex flex-col gap-2 sm:flex-row sm:items-start">
                <Input
                  aria-label={`Environment variable ${index + 1} name`}
                  value={row.key}
                  onChange={(event) =>
                    setEnvRows((rows) =>
                      rows.map((entry, entryIndex) =>
                        entryIndex === index ? { ...entry, key: event.target.value } : entry,
                      ),
                    )
                  }
                  placeholder="KEY"
                  spellCheck={false}
                  className="font-mono text-[12px] sm:w-[38%]"
                />
                <Input
                  aria-label={`Environment variable ${index + 1} value`}
                  value={row.value}
                  onChange={(event) =>
                    setEnvRows((rows) =>
                      rows.map((entry, entryIndex) =>
                        entryIndex === index ? { ...entry, value: event.target.value } : entry,
                      ),
                    )
                  }
                  placeholder="value"
                  spellCheck={false}
                  className="font-mono text-[12px]"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="self-end shrink-0 sm:mt-0.5 sm:self-auto"
                  onClick={() => setEnvRows((rows) => rows.filter((_, i) => i !== index))}
                  aria-label="Remove environment variable"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setEnvRows((rows) => [...rows, { key: '', value: '' }])}
          >
            <Plus className="h-3.5 w-3.5" />
            Add variable
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        title="Process supervision"
        description="Controls how Server-manager restarts the application after unexpected exits."
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Port" hint="Optional">
            <Input
              value={values.port}
              onChange={(event) => update('port', event.target.value)}
              placeholder="3000"
              inputMode="numeric"
              className="font-mono text-[12px]"
            />
          </Field>
          <Field label="Restart policy">
            <Select
              value={values.restartPolicy}
              onValueChange={(value) => update('restartPolicy', value as RestartPolicy)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="on-failure">On failure</SelectItem>
                <SelectItem value="always">Always</SelectItem>
                <SelectItem value="never">Never</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Max restarts">
            <Input
              type="number"
              min={0}
              max={100}
              value={values.maxRestarts}
              onChange={(event) => update('maxRestarts', Number(event.target.value))}
            />
          </Field>
          <Field label="Restart delay (ms)">
            <Input
              type="number"
              min={0}
              max={300000}
              value={values.restartDelayMs}
              onChange={(event) => update('restartDelayMs', Number(event.target.value))}
            />
          </Field>
        </div>
        <Field
          label="Graceful stop timeout (ms)"
          hint="SIGTERM, then SIGKILL after this timeout"
        >
          <Input
            type="number"
            min={500}
            max={120000}
            value={values.stopTimeoutMs}
            onChange={(event) => update('stopTimeoutMs', Number(event.target.value))}
            className="sm:max-w-[220px]"
          />
        </Field>
        <div className="flex items-center gap-2 text-[10.5px] leading-5 text-subtle">
          <GitBranch className="h-3.5 w-3.5 shrink-0" />
          Deployments run from the configured branch and are recorded with the resolved commit hash.
        </div>
      </SectionCard>

      {error ? (
        <div className="rounded-md border border-danger/25 bg-danger/[0.06] px-3.5 py-2.5 text-[11.5px] text-danger/90">
          {error}
        </div>
      ) : null}

      <div className="flex flex-col-reverse gap-2 border-t border-line pt-4 sm:flex-row sm:justify-end">
        {onCancel ? (
          <Button type="button" variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? (
            <span className="h-3 w-3 animate-spin rounded-full border border-current border-t-transparent" />
          ) : null}
          {submitLabel ?? (project ? 'Save changes' : 'Register project')}
        </Button>
      </div>
    </form>
  );
}

function Field({
  label,
  hint,
  required,
  children,
}: {
  label: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label required={required} hint={hint}>
        {label}
      </Label>
      {children}
    </div>
  );
}

export function AddProjectDialog({
  trigger,
  onCreated,
}: {
  trigger: React.ReactNode;
  onCreated?: (project: ProjectDto) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const mutation = useCreateProjectDialog();
  return (
    <>
      <span onClick={() => setOpen(true)}>{trigger}</span>
      <DialogShell open={open} onOpenChange={setOpen}>
        <div className="border-b border-line px-5 py-4 pr-12">
          <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-ink">
            Register a project
          </h2>
          <p className="mt-1 text-[12px] leading-5 text-subtle">
            Server-manager will clone the repository on first deploy. Nothing is written until you deploy.
          </p>
        </div>
        <div className="max-h-[74vh] overflow-y-auto p-5">
          <ProjectForm
            submitLabel="Register project"
            isSubmitting={mutation.isPending}
            onCancel={() => setOpen(false)}
            onSubmit={async (input) => {
              const project = await mutation.mutateAsync(input);
              setOpen(false);
              onCreated?.(project);
            }}
          />
        </div>
      </DialogShell>
    </>
  );
}

function DialogShell({
  open,
  onOpenChange,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl gap-0 p-0">{children}</DialogContent>
    </Dialog>
  );
}

function useCreateProjectDialog() {
  return useCreateProject();
}
