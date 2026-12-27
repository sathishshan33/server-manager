import * as React from 'react';
import {
  Check,
  ChevronDown,
  CircleAlert,
  Loader2,
  Rocket,
  Terminal,
  X,
} from 'lucide-react';
import type { DeployRequest, ProjectDto } from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { useDeployProject } from '@/hooks/use-project-actions';
import { useRealtime } from '@/hooks/use-realtime';
import { ApiError } from '@/lib/api';

interface StreamLine {
  stream: 'stdout' | 'stderr' | 'system';
  message: string;
  timestamp: string;
}

type Phase = 'idle' | 'running' | 'success' | 'failed';

export function DeployDialog({
  project,
  open,
  onOpenChange,
  commitHash,
}: {
  project: ProjectDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commitHash?: string;
}) {
  const deploy = useDeployProject();
  const { subscribeDeploymentLogs } = useRealtime();
  const [force, setForce] = React.useState(false);
  const [preserveEnv, setPreserveEnv] = React.useState(false);
  const [showOptions, setShowOptions] = React.useState(true);
  const [phase, setPhase] = React.useState<Phase>('idle');
  const [error, setError] = React.useState<string | null>(null);
  const [lines, setLines] = React.useState<StreamLine[]>([]);
  const scrollRef = React.useRef<HTMLDivElement>(null);

  const oneShotExecutions = project.executions ?? [];
  const runners = project.runners ?? [];
  const [selectedRunnerIds, setSelectedRunnerIds] = React.useState<Set<string>>(
    () => new Set(runners.map((r) => r.id)),
  );
  const selectedRunners = runners.filter((r) => selectedRunnerIds.has(r.id));

  const pipeline = [
    project.sourceType === 'git' ? 'clone / verify' : 'validate folder',
    ...(project.sourceType === 'git' ? ['fetch', 'checkout'] : []),
    ...oneShotExecutions.map((execution) => execution.label),
    'stop current',
    selectedRunners.length > 0
      ? `start ${selectedRunners.map((r) => r.label).join(', ')}`
      : 'start runners',
    'record',
  ];

  React.useEffect(() => {
    if (open) {
      setPhase('idle');
      setError(null);
      setLines([]);
      setForce(false);
      setPreserveEnv(false);
      setShowOptions(true);
      setSelectedRunnerIds(new Set((project.runners ?? []).map((r) => r.id)));
    }
  }, [open, commitHash, project.runners]);

  const toggleRunner = (runnerId: string) => {
    setSelectedRunnerIds((current) => {
      const next = new Set(current);
      if (next.has(runnerId)) next.delete(runnerId);
      else next.add(runnerId);
      return next;
    });
  };

  React.useEffect(() => {
    if (!open) return;
    const unsubscribe = subscribeDeploymentLogs(project.id, (event) => {
      setLines((current) => [
        ...current.slice(-2500),
        { stream: event.stream, message: event.message, timestamp: event.timestamp },
      ]);
    });
    return unsubscribe;
  }, [open, project.id, subscribeDeploymentLogs]);

  React.useEffect(() => {
    if (phase === 'running' && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lines, phase]);

  const startDeployment = async () => {
    setPhase('running');
    setError(null);
    setLines([]);
    setShowOptions(false);
    try {
      const request: DeployRequest = {
        ...(project.sourceType === 'git' && force ? { force: true } : {}),
        ...(project.sourceType === 'git' && preserveEnv ? { preserveEnv: true } : {}),
        ...(project.sourceType === 'git' && commitHash ? { commitHash } : {}),
        runnerIds: selectedRunners.map((r) => r.id),
      };
      await deploy.mutateAsync({ projectId: project.id, ...request });
      setPhase('success');
    } catch (deploymentError) {
      setPhase('failed');
      setError(
        deploymentError instanceof ApiError || deploymentError instanceof Error
          ? deploymentError.message
          : 'Deployment failed',
      );
    }
  };

  const handleOpenChange = (next: boolean) => {
    if (!next && phase === 'running') return;
    onOpenChange(next);
  };

  const isRunning = phase === 'running';

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-2xl gap-0 p-0" onEscapeKeyDown={(event) => isRunning && event.preventDefault()}>
        <DialogHeader className="pr-12">
          <div className="flex items-center gap-2">
            <div className="grid h-7 w-7 place-items-center rounded-md border border-line bg-elevated">
              <Rocket className="h-3.5 w-3.5 text-accent" />
            </div>
            <div>
              <DialogTitle>Deploy {project.name}</DialogTitle>
              <DialogDescription className="mt-0.5">
                {project.sourceType === 'local'
                  ? 'Deploy from the local folder and restart the runner.'
                  : commitHash
                    ? `Redeploy commit ${commitHash.slice(0, 8)} from ${project.branch}.`
                    : `Build and restart from branch ${project.branch}.`}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="max-h-[70vh] overflow-y-auto p-5">
          {showOptions ? (
            <div className="space-y-5">
              <div className="rounded-lg border border-line bg-[#0a0c0f] p-4">
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded border border-line bg-elevated">
                    <Terminal className="h-3.5 w-3.5 text-muted" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-ink">
                      {project.sourceType === 'local'
                        ? project.installDirectory
                        : project.repositoryUrl}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10px] text-subtle">
                      {project.sourceType === 'git' ? (
                        <span>branch {project.branch}</span>
                      ) : (
                        <span>local folder · no clone or pull</span>
                      )}
                      {project.sourceType === 'git' ? (
                        <span className="truncate">{project.installDirectory}</span>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                {project.sourceType === 'git' ? (
                  <div className="flex items-center justify-between gap-4 rounded-md border border-line bg-white/[0.015] px-3.5 py-3">
                    <div>
                      <Label className="normal-case tracking-normal text-[12px] text-ink">
                        Force checkout
                      </Label>
                      <p className="mt-0.5 text-[11px] text-subtle">
                        Discard tracked local changes. Untracked files are kept.
                      </p>
                    </div>
                    <Switch checked={force} onCheckedChange={setForce} />
                  </div>
                ) : null}
                {project.sourceType === 'git' ? (
                  <div className="flex items-center justify-between gap-4 rounded-md border border-line bg-white/[0.015] px-3.5 py-3">
                    <div>
                      <Label className="normal-case tracking-normal text-[12px] text-ink">
                        Preserve .env
                      </Label>
                      <p className="mt-0.5 text-[11px] text-subtle">
                        Back up .env before checkout and restore it afterward.
                      </p>
                    </div>
                    <Switch checked={preserveEnv} onCheckedChange={setPreserveEnv} />
                  </div>
                ) : null}
                {project.sourceType === 'git' && force ? (
                  <div className="flex gap-2 rounded-md border border-warning/20 bg-warning/[0.06] px-3 py-2.5 text-[11px] leading-5 text-warning/90">
                    <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    Local commits aren&apos;t deleted, but tracked uncommitted changes will be
                    overwritten. Server-manager will never remove untracked files automatically.
                  </div>
                ) : null}
              </div>

              {runners.length > 0 ? (
                <div className="rounded-md border border-line/70 px-3.5 py-3">
                  <div className="flex items-center justify-between">
                    <div className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-subtle">
                      Runners to start ({selectedRunnerIds.size}/{runners.length})
                    </div>
                    {runners.length > 1 ? (
                      <div className="flex items-center gap-2 text-[10px]">
                        <button
                          type="button"
                          onClick={() => setSelectedRunnerIds(new Set(runners.map((r) => r.id)))}
                          className="text-accent hover:underline"
                        >
                          All
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedRunnerIds(new Set())}
                          className="text-subtle hover:text-muted hover:underline"
                        >
                          None
                        </button>
                      </div>
                    ) : null}
                  </div>
                  <div className="mt-2 space-y-1.5">
                    {runners.map((r, index) => {
                      const checked = selectedRunnerIds.has(r.id);
                      return (
                        <button
                          key={r.id}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          onClick={() => toggleRunner(r.id)}
                          className={cn(
                            'flex w-full items-center gap-2.5 rounded border px-2.5 py-2 text-left transition-colors',
                            checked
                              ? 'border-accent/40 bg-accent/[0.06]'
                              : 'border-line bg-white/[0.015] hover:border-line-strong',
                          )}
                        >
                          <span
                            className={cn(
                              'grid h-3.5 w-3.5 shrink-0 place-items-center rounded border transition-colors',
                              checked
                                ? 'border-accent bg-accent text-black'
                                : 'border-line-strong bg-transparent',
                            )}
                          >
                            {checked ? <Check className="h-2.5 w-2.5 stroke-[3]" /> : null}
                          </span>
                          <span className="font-mono text-[9px] text-subtle">
                            {String(index + 1).padStart(2, '0')}
                          </span>
                          <span className="truncate text-[11px] font-medium text-ink">
                            {r.label}
                          </span>
                          <code className="ml-auto max-w-[240px] truncate font-mono text-[9.5px] text-subtle">
                            {r.command}
                          </code>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="rounded-md border border-line/70 px-3.5 py-3">
                <div className="font-mono text-[9.5px] uppercase tracking-[0.1em] text-subtle">
                  Pipeline
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted">
                  {pipeline.map((step, index) => (
                    <React.Fragment key={`${step}-${index}`}>
                      <span className="rounded border border-line bg-elevated/50 px-1.5 py-0.5 font-mono text-[9.5px]">
                        {step}
                      </span>
                      {index < pipeline.length - 1 ? (
                        <ChevronDown className="h-2.5 w-2.5 -rotate-90 text-subtle/60" />
                      ) : null}
                    </React.Fragment>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {phase === 'running' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                  ) : phase === 'success' ? (
                    <div className="grid h-5 w-5 place-items-center rounded-full bg-success/15">
                      <Check className="h-3 w-3 text-success" />
                    </div>
                  ) : (
                    <div className="grid h-5 w-5 place-items-center rounded-full bg-danger/15">
                      <X className="h-3 w-3 text-danger" />
                    </div>
                  )}
                  <div className="text-[12.5px] font-medium text-ink">
                    {phase === 'running'
                      ? 'Deployment in progress'
                      : phase === 'success'
                        ? 'Deployment completed'
                        : 'Deployment failed'}
                  </div>
                </div>
                <div className="font-mono text-[9.5px] uppercase tracking-[0.08em] text-subtle">
                  {phase === 'running' ? 'streaming' : phase === 'success' ? 'success' : 'failed'}
                </div>
              </div>
              {phase === 'failed' && error ? (
                <div className="rounded-md border border-danger/20 bg-danger/[0.06] px-3 py-2 text-[11px] text-danger/90">
                  {error}
                </div>
              ) : null}
              <div
                ref={scrollRef}
                className="terminal-surface h-[300px] overflow-y-auto rounded-lg border border-line py-2 font-mono"
              >
                {lines.length === 0 ? (
                  <div className="px-4 py-3 text-[11px] text-subtle">
                    Waiting for deployment output…
                  </div>
                ) : (
                  lines.map((line, index) => (
                    <div
                      key={`${line.timestamp}-${index}`}
                      className={cn(
                        'grid grid-cols-[74px_46px_minmax(0,1fr)] gap-2 px-3 py-[2px] text-[10.5px] leading-[1.7]',
                        line.stream === 'stderr'
                          ? 'text-danger/90'
                          : line.stream === 'system'
                            ? 'text-info/70'
                            : 'text-[#c4c8ce]',
                      )}
                    >
                      <span className="text-subtle/70">
                        {new Date(line.timestamp).toLocaleTimeString([], {
                          hour12: false,
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                      <span className="uppercase text-subtle/60">{line.stream}</span>
                      <span className="whitespace-pre-wrap break-words">{line.message}</span>
                    </div>
                  ))
                )}
              </div>
              <p className="text-[10.5px] leading-5 text-subtle">
                Deployment output is also stored in the project&apos;s deployment history.
              </p>
            </div>
          )}
        </div>

        <DialogFooter>
          {showOptions ? (
            <>
              <Button variant="secondary" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                onClick={() => void startDeployment()}
                disabled={runners.length > 0 && selectedRunnerIds.size === 0}
              >
                <Rocket className="h-3.5 w-3.5" />
                {commitHash ? 'Redeploy commit' : 'Start deployment'}
              </Button>
            </>
          ) : phase === 'running' ? (
            <div className="flex items-center gap-2 text-[11px] text-subtle">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
              Keep this window open to watch progress. You can close it once finished.
            </div>
          ) : (
            <>
              {phase === 'failed' ? (
                <Button variant="secondary" onClick={() => setShowOptions(true)}>
                  Change options
                </Button>
              ) : null}
              <Button onClick={() => onOpenChange(false)}>Close</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
