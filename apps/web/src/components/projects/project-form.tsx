import * as React from 'react';
import {
  ChevronDown,
  ChevronUp,
  FolderOpen,
  GitBranch,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  GitBranch as GitBranchType,
  ProjectCreateInput,
  ProjectDependencyInput,
  ProjectDependencyKind,
  ProjectDto,
  ProjectExecutionInput,
  ProjectManualExecutionInput,
  ProjectRunnerInput,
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
import { useProjects, useSystemdUnits } from '@/hooks/use-queries';
import { cn } from '@/lib/utils';

type EnvRow = { key: string; value: string };

interface ExecutionRow {
  id: string;
  label: string;
  command: string;
  workingDirectory: string;
}

interface RunnerRow {
  id: string;
  label: string;
  command: string;
  workingDirectory: string;
  port: string;
}

interface ManualExecutionRow {
  id: string;
  label: string;
  command: string;
  workingDirectory: string;
}

interface DependencyRow {
  id: string;
  kind: ProjectDependencyKind;
  target: string;
  label?: string;
}

interface ProjectFormValue {
  name: string;
  sourceType: ProjectSourceType;
  repositoryUrl: string;
  branch: string;
  installDirectory: string;
  executions: ExecutionRow[];
  runners: RunnerRow[];
  manualExecutions: ManualExecutionRow[];
  dependencies: DependencyRow[];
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
          id: execution.id,
          label: execution.label,
          command: execution.command,
          workingDirectory: execution.workingDirectory ?? '',
        }))
      : [],
    runners: project?.runners
      ? project.runners.map((runner) => ({
          id: runner.id,
          label: runner.label,
          command: runner.command,
          workingDirectory: runner.workingDirectory ?? '',
          port: runner.port ? String(runner.port) : '',
        }))
      : [],
    manualExecutions: project?.manualExecutions
      ? project.manualExecutions.map((execution) => ({
          ...execution,
          workingDirectory: execution.workingDirectory ?? '',
        }))
      : [],
    dependencies: project?.dependencies
      ? project.dependencies.map((dep) => ({
          id: dep.id,
          kind: dep.kind,
          target: dep.target,
          label: dep.label,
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
  const [sectionResetKey, setSectionResetKey] = React.useState(0);
  const [forceAllOpen, setForceAllOpen] = React.useState<boolean | null>(null);
  const { data: allProjects = [] } = useProjects();
  const { data: systemdUnitsData } = useSystemdUnits();
  const otherProjects = React.useMemo(
    () => allProjects.filter((entry) => entry.id !== project?.id),
    [allProjects, project?.id],
  );
  const systemdUnits = systemdUnitsData?.units ?? [];
  const systemdDatalistId = React.useId();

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

  const addExecution = () => {
    setValues((current) => {
      const execution: ExecutionRow = {
        id: newExecutionId(),
        label: '',
        command: '',
        workingDirectory: '',
      };
      return { ...current, executions: [...current.executions, execution] };
    });
  };

  const removeExecution = (index: number) => {
    setValues((current) => ({
      ...current,
      executions: current.executions.filter((_, entryIndex) => entryIndex !== index),
    }));
  };

  const updateRunner = (index: number, patch: Partial<RunnerRow>) => {
    setValues((current) => ({
      ...current,
      runners: current.runners.map((runner, entryIndex) =>
        entryIndex === index ? { ...runner, ...patch } : runner,
      ),
    }));
  };

  const addRunner = () => {
    setValues((current) => ({
      ...current,
      runners: [
        ...current.runners,
        {
          id: newExecutionId(),
          label: '',
          command: '',
          workingDirectory: '',
          port: '',
        },
      ],
    }));
  };

  const removeRunner = (index: number) => {
    setValues((current) => ({
      ...current,
      runners: current.runners.filter((_, entryIndex) => entryIndex !== index),
    }));
  };

  const moveRunner = (index: number, delta: -1 | 1) => {
    setValues((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.runners.length) return current;
      const runners = [...current.runners];
      const [runner] = runners.splice(index, 1);
      if (!runner) return current;
      runners.splice(target, 0, runner);
      return { ...current, runners };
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

  const updateManualExecution = (index: number, patch: Partial<ManualExecutionRow>) => {
    setValues((current) => ({
      ...current,
      manualExecutions: current.manualExecutions.map((execution, entryIndex) =>
        entryIndex === index ? { ...execution, ...patch } : execution,
      ),
    }));
  };

  const addManualExecution = () => {
    setValues((current) => ({
      ...current,
      manualExecutions: [
        ...current.manualExecutions,
        {
          id: newExecutionId(),
          label: '',
          command: '',
          workingDirectory: '',
        },
      ],
    }));
  };

  const removeManualExecution = (index: number) => {
    setValues((current) => ({
      ...current,
      manualExecutions: current.manualExecutions.filter((_, entryIndex) => entryIndex !== index),
    }));
  };

  const moveManualExecution = (index: number, delta: -1 | 1) => {
    setValues((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.manualExecutions.length) return current;
      const manualExecutions = [...current.manualExecutions];
      const [execution] = manualExecutions.splice(index, 1);
      if (!execution) return current;
      manualExecutions.splice(target, 0, execution);
      return { ...current, manualExecutions };
    });
  };

  const addDependency = (kind: ProjectDependencyKind = 'systemd') => {
    setValues((current) => ({
      ...current,
      dependencies: [
        ...current.dependencies,
        {
          id: newExecutionId(),
          kind,
          target: kind === 'project' ? (otherProjects[0]?.id ?? '') : '',
          label: kind === 'project' ? otherProjects[0]?.name : undefined,
        },
      ],
    }));
  };

  const updateDependency = (index: number, patch: Partial<DependencyRow>) => {
    setValues((current) => ({
      ...current,
      dependencies: current.dependencies.map((dep, entryIndex) =>
        entryIndex === index ? { ...dep, ...patch } : dep,
      ),
    }));
  };

  const removeDependency = (index: number) => {
    setValues((current) => ({
      ...current,
      dependencies: current.dependencies.filter((_, entryIndex) => entryIndex !== index),
    }));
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
    if (values.executions.some((execution) => !execution.command.trim())) {
      return setError('Every deployment execution needs a command.');
    }
    if (values.runners.length === 0) {
      return setError('Add at least one runner.');
    }
    if (values.runners.some((runner) => !runner.command.trim())) {
      return setError('Every runner needs a command.');
    }
    for (const runner of values.runners) {
      const trimmedPort = runner.port.trim();
      if (trimmedPort) {
        const parsed = Number(trimmedPort);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
          return setError(`Runner "${runner.label || 'runner'}" port must be between 1 and 65535.`);
        }
      }
    }
    if (values.manualExecutions.some((execution) => !execution.command.trim())) {
      return setError('Every manual execution needs a command.');
    }
    for (const dep of values.dependencies) {
      if (dep.kind === 'project' && !dep.target.trim()) {
        return setError('Select a target project for every project dependency.');
      }
      if (dep.kind === 'systemd' && !dep.target.trim()) {
        return setError('Specify a systemd unit name for every systemd dependency.');
      }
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
    }));
    const runners: ProjectRunnerInput[] = values.runners.map((runner) => ({
      id: runner.id,
      label: runner.label.trim() || undefined,
      command: runner.command.trim(),
      workingDirectory: runner.workingDirectory.trim() || undefined,
      port: runner.port.trim() ? Number(runner.port) : null,
    }));
    const manualExecutions: ProjectManualExecutionInput[] = values.manualExecutions.map(
      (execution) => ({
        id: execution.id,
        label: execution.label.trim() || undefined,
        command: execution.command.trim(),
        workingDirectory: execution.workingDirectory.trim() || undefined,
      }),
    );
    const dependencies: ProjectDependencyInput[] = values.dependencies.map((dep) => ({
      id: dep.id,
      kind: dep.kind,
      target: dep.target.trim(),
      label: dep.label?.trim() || undefined,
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
      runners,
      manualExecutions,
      dependencies,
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
    <form onSubmit={(event) => void handleSubmit(event)} className={cn('space-y-3', className)}>
      <div className="flex items-center justify-end gap-2 px-0.5 text-[10.5px] text-subtle">
        <button
          type="button"
          onClick={() => {
            setForceAllOpen(true);
            setSectionResetKey((k) => k + 1);
          }}
          className="hover:text-ink hover:underline"
        >
          Expand all
        </button>
        <span className="text-line-strong">·</span>
        <button
          type="button"
          onClick={() => {
            setForceAllOpen(false);
            setSectionResetKey((k) => k + 1);
          }}
          className="hover:text-ink hover:underline"
        >
          Collapse all
        </button>
      </div>

      <SectionCard
        key={`source-${sectionResetKey}`}
        collapsible
        defaultOpen={forceAllOpen ?? false}
        badge={
          <span className="rounded border border-line bg-white/[0.04] px-1.5 py-px font-mono text-[9px] uppercase text-subtle">
            {values.sourceType}
          </span>
        }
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
              : 'Optional - defaults to a new folder named after the repository'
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

      <SectionCard
        key={`executions-${sectionResetKey}`}
        collapsible
        defaultOpen={forceAllOpen ?? false}
        badge={
          <span className="rounded border border-line bg-white/[0.04] px-1.5 py-px font-mono text-[9px] text-subtle">
            {values.executions.length}
          </span>
        }
        title="Deployment Executions"
        description="Optional one-shot commands run top-to-bottom on every deploy before runners are restarted (e.g. npm ci, npm run build)."
      >
        <div className="space-y-2">
          {values.executions.length === 0 ? (
            <div className="rounded-md border border-dashed border-line px-4 py-5 text-center text-[11.5px] text-subtle">
              No deployment executions configured. Deploy will go straight to restarting runners.
            </div>
          ) : (
            values.executions.map((execution, index) => (
              <div
                key={execution.id}
                className="rounded-md border border-line bg-white/[0.012] p-2.5 transition-colors"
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
        key={`runners-${sectionResetKey}`}
        collapsible
        defaultOpen={forceAllOpen ?? false}
        badge={
          <span className="rounded border border-accent/30 bg-accent/10 px-1.5 py-px font-mono text-[9px] text-accent">
            {values.runners.length} {values.runners.length === 1 ? 'runner' : 'runners'}
          </span>
        }
        title="Runners"
        description="Long-lived supervised processes for this project. Order sets both selection modal order and sequential startup order."
      >
        <div className="space-y-2">
          {values.runners.length === 0 ? (
            <div className="rounded-md border border-dashed border-accent/35 bg-accent/[0.03] px-4 py-5 text-center text-[11.5px] text-subtle">
              No runners configured. Add at least one runner (e.g. API server, worker, scheduler).
            </div>
          ) : (
            values.runners.map((runner, index) => (
              <div
                key={runner.id}
                className="rounded-md border border-accent/25 bg-accent/[0.035] p-2.5 transition-colors"
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                  <div className="flex shrink-0 items-center gap-0.5 sm:pt-0.5">
                    <button
                      type="button"
                      aria-label={`Move runner ${index + 1} up`}
                      disabled={index === 0}
                      onClick={() => moveRunner(index, -1)}
                      className="grid h-6 w-5 place-items-center rounded text-subtle/70 transition-colors hover:bg-white/[0.06] hover:text-muted disabled:pointer-events-none disabled:opacity-25"
                    >
                      <ChevronUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move runner ${index + 1} down`}
                      disabled={index === values.runners.length - 1}
                      onClick={() => moveRunner(index, 1)}
                      className="grid h-6 w-5 place-items-center rounded text-subtle/70 transition-colors hover:bg-white/[0.06] hover:text-muted disabled:pointer-events-none disabled:opacity-25"
                    >
                      <ChevronDown className="h-3 w-3" />
                    </button>
                    <span className="w-5 text-center font-mono text-[9px] text-subtle/80">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                  </div>
                  <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[140px_minmax(0,1fr)_96px]">
                    <Input
                      aria-label={`Runner ${index + 1} label`}
                      value={runner.label}
                      onChange={(event) => updateRunner(index, { label: event.target.value })}
                      placeholder="Label"
                      className="text-[12px]"
                    />
                    <Input
                      aria-label={`Runner ${index + 1} command`}
                      value={runner.command}
                      onChange={(event) => updateRunner(index, { command: event.target.value })}
                      placeholder="npm start"
                      spellCheck={false}
                      className="font-mono text-[12px]"
                    />
                    <Input
                      aria-label={`Runner ${index + 1} port`}
                      value={runner.port}
                      onChange={(event) => updateRunner(index, { port: event.target.value })}
                      placeholder="Port"
                      inputMode="numeric"
                      className="font-mono text-[12px]"
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      onClick={() => removeRunner(index)}
                      aria-label={`Remove runner ${index + 1}`}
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
                    value={runner.workingDirectory}
                    onChange={(value) =>
                      updateRunner(index, { workingDirectory: value })
                    }
                    scope={values.sourceType === 'local' ? 'local' : 'git'}
                  />
                </div>
              </div>
            ))
          )}
          <Button type="button" variant="outline" size="sm" onClick={addRunner}>
            <Plus className="h-3.5 w-3.5" />
            Add runner
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        key={`manual-${sectionResetKey}`}
        collapsible
        defaultOpen={forceAllOpen ?? false}
        badge={
          <span className="rounded border border-line bg-white/[0.04] px-1.5 py-px font-mono text-[9px] text-subtle">
            {values.manualExecutions.length}
          </span>
        }
        title="Manual Executions"
        description="Optional commands you can trigger manually after deployment by clicking Run next to each item. Never run automatically on deploy."
      >
        <div className="space-y-2">
          {values.manualExecutions.length === 0 ? (
            <div className="rounded-md border border-dashed border-line px-4 py-5 text-center text-[11.5px] text-subtle">
              No manual executions configured. Add commands like migrations, seeds, or cache clears.
            </div>
          ) : (
            values.manualExecutions.map((execution, index) => (
              <div
                key={execution.id}
                className="rounded-md border border-line bg-white/[0.012] p-2.5 transition-colors"
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                  <div className="flex shrink-0 items-center gap-0.5 sm:pt-0.5">
                    <button
                      type="button"
                      aria-label={`Move manual execution ${index + 1} up`}
                      disabled={index === 0}
                      onClick={() => moveManualExecution(index, -1)}
                      className="grid h-6 w-5 place-items-center rounded text-subtle/70 transition-colors hover:bg-white/[0.06] hover:text-muted disabled:pointer-events-none disabled:opacity-25"
                    >
                      <ChevronUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`Move manual execution ${index + 1} down`}
                      disabled={index === values.manualExecutions.length - 1}
                      onClick={() => moveManualExecution(index, 1)}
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
                      aria-label={`Manual execution ${index + 1} label`}
                      value={execution.label}
                      onChange={(event) =>
                        updateManualExecution(index, { label: event.target.value })
                      }
                      placeholder="Label"
                      className="text-[12px]"
                    />
                    <Input
                      aria-label={`Manual execution ${index + 1} command`}
                      value={execution.command}
                      onChange={(event) =>
                        updateManualExecution(index, { command: event.target.value })
                      }
                      placeholder="npm run db:migrate"
                      spellCheck={false}
                      className="font-mono text-[12px]"
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 shrink-0"
                      onClick={() => removeManualExecution(index)}
                      aria-label={`Remove manual execution ${index + 1}`}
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
                      updateManualExecution(index, { workingDirectory: value })
                    }
                    scope={values.sourceType === 'local' ? 'local' : 'git'}
                  />
                </div>
              </div>
            ))
          )}
          <Button type="button" variant="outline" size="sm" onClick={addManualExecution}>
            <Plus className="h-3.5 w-3.5" />
            Add manual execution
          </Button>
        </div>
      </SectionCard>

      <SectionCard
        key={`env-${sectionResetKey}`}
        collapsible
        defaultOpen={forceAllOpen ?? false}
        badge={
          <span className="rounded border border-line bg-white/[0.04] px-1.5 py-px font-mono text-[9px] text-subtle">
            {envRows.length}
          </span>
        }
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
        key={`deps-${sectionResetKey}`}
        collapsible
        defaultOpen={forceAllOpen ?? false}
        badge={
          <span className="rounded border border-line bg-white/[0.04] px-1.5 py-px font-mono text-[9px] text-subtle">
            {values.dependencies.length}
          </span>
        }
        title="Dependencies"
        description="Optional. Server-manager starts projects in dependency order and waits for selected systemd units to be active before starting."
      >
        <datalist id={systemdDatalistId}>
          {systemdUnits.map((item) => (
            <option key={`${item.scope}:${item.unit}`} value={item.unit}>
              {item.description ? `${item.scope} - ${item.description}` : item.scope}
            </option>
          ))}
        </datalist>
        <div className="space-y-2.5">
          {values.dependencies.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line-strong px-3.5 py-4 text-center text-[11.5px] text-subtle">
              No startup dependencies configured. This service will start immediately.
            </div>
          ) : (
            values.dependencies.map((dep, index) => (
              <div
                key={dep.id}
                className="grid gap-2.5 rounded-lg border border-line bg-surface-1/60 p-3 sm:grid-cols-[150px_1fr_auto]"
              >
                <Select
                  value={dep.kind}
                  onValueChange={(nextKind) => {
                    const kind = nextKind as ProjectDependencyKind;
                    if (kind === 'project') {
                      const first = otherProjects[0];
                      updateDependency(index, {
                        kind,
                        target: first?.id ?? '',
                        label: first?.name,
                      });
                    } else {
                      updateDependency(index, { kind, target: '', label: undefined });
                    }
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="systemd">Systemd service</SelectItem>
                    <SelectItem value="project" disabled={otherProjects.length === 0}>
                      Project
                    </SelectItem>
                  </SelectContent>
                </Select>

                {dep.kind === 'project' ? (
                  <Select
                    value={dep.target}
                    onValueChange={(targetId) => {
                      const matched = otherProjects.find((entry) => entry.id === targetId);
                      updateDependency(index, {
                        target: targetId,
                        label: matched?.name,
                      });
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select a project..." />
                    </SelectTrigger>
                    <SelectContent>
                      {otherProjects.map((entry) => (
                        <SelectItem key={entry.id} value={entry.id}>
                          {entry.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    list={systemdDatalistId}
                    value={dep.target}
                    onChange={(event) => updateDependency(index, { target: event.target.value })}
                    placeholder="mariadb.service, redis.service, network-online.target..."
                    className="font-mono text-[12px]"
                  />
                )}

                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove dependency"
                  onClick={() => removeDependency(index)}
                  className="text-subtle hover:text-danger"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => addDependency('systemd')}
            >
              <Plus className="h-3.5 w-3.5" />
              Add systemd / daemon
            </Button>
            {otherProjects.length > 0 ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => addDependency('project')}
              >
                <Plus className="h-3.5 w-3.5" />
                Add project
              </Button>
            ) : null}
          </div>
        </div>
      </SectionCard>

      <SectionCard
        key={`supervision-${sectionResetKey}`}
        collapsible
        defaultOpen={forceAllOpen ?? false}
        badge={
          <span className="rounded border border-line bg-white/[0.04] px-1.5 py-px font-mono text-[9px] text-subtle">
            {values.restartPolicy.replace('-', ' ')}
          </span>
        }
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
              onChange={(event) => {
                const parsed = Number(event.target.value);
                if (Number.isFinite(parsed)) update('maxRestarts', parsed);
              }}
            />
          </Field>
          <Field label="Restart delay (ms)">
            <Input
              type="number"
              min={0}
              max={300000}
              value={values.restartDelayMs}
              onChange={(event) => {
                const parsed = Number(event.target.value);
                if (Number.isFinite(parsed)) update('restartDelayMs', parsed);
              }}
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
            onChange={(event) => {
              const parsed = Number(event.target.value);
              if (Number.isFinite(parsed)) update('stopTimeoutMs', parsed);
            }}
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
