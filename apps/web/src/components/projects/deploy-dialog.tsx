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
import type { DeployRequest, LogType, ProjectDto } from '@server-manager/shared';
import { parseStoredDeploymentLogs } from '@/components/deployments/deployment-log-dialog';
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
import { useActiveTasks } from '@/hooks/use-queries';
import { useRealtime } from '@/hooks/use-realtime';
import { api, ApiError } from '@/lib/api';

interface StreamLine {
  stream: LogType;
  message: string;
  timestamp: string;
}

type Phase = 'idle' | 'running' | 'success' | 'failed';

const STREAM_BADGE_CLASSES: Record<LogType, string> = {
  stdout: 'border-line-strong/80 bg-white/[0.03] text-muted',
  stderr: 'border-danger/35 bg-danger/[0.12] text-danger',
  system: 'border-info/35 bg-info/[0.10] text-info',
};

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
  const activeTasks = useActiveTasks();
  const { subscribeDeploymentLogs } = useRealtime();
  const [force, setForce] = React.useState(false);
  const [preserveEnv, setPreserveEnv] = React.useState(false);
  const [showOptions, setShowOptions] = React.useState(true);
  const [phase, setPhase] = React.useState<Phase>('idle');
  const [error, setError] = React.useState<string | null>(null);
  const [lines, setLines] = React.useState<StreamLine[]>([]);
  const [trackedDeploymentId, setTrackedDeploymentId] = React.useState<string | null>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const seenSignaturesRef = React.useRef(new Set<string>());
  const localMutatingRef = React.useRef(false);

  const serverActiveDeploy = React.useMemo(
    () =>
      activeTasks.data?.deployments.find((d) => d.projectId === project.id) ?? null,
    [activeTasks.data?.deployments, project.id],
  );

  const oneShotExecutions = project.executions ?? [];
  const runners = project.runners ?? [];
  const backupFiles = project.backupFiles ?? [];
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

  // Hydrate dialog state on open: if a deployment is already running on the server
  // (e.g. after a browser refresh), attach directly to its live progress & buffered logs.
  React.useEffect(() => {
    if (!open) {
      if (!localMutatingRef.current) {
        setTrackedDeploymentId(null);
        seenSignaturesRef.current = new Set();
      }
      return;
    }

    if (serverActiveDeploy) {
      setShowOptions(false);
      setPhase('running');
      setError(null);
      setTrackedDeploymentId(serverActiveDeploy.deploymentId);
      return;
    }

    if (!localMutatingRef.current) {
      setPhase('idle');
      setError(null);
      setLines([]);
      seenSignaturesRef.current = new Set();
      setTrackedDeploymentId(null);
      setForce(false);
      setPreserveEnv(false);
      setShowOptions(true);
      setSelectedRunnerIds(new Set((project.runners ?? []).map((r) => r.id)));
    }
  }, [open, commitHash, project.runners, serverActiveDeploy?.deploymentId]);

  // Fetch buffered deployment logs when attaching to an already-running deployment
  React.useEffect(() => {
    if (!open || !trackedDeploymentId || localMutatingRef.current) return;
    let cancelled = false;
    void api.deployments
      .get(trackedDeploymentId)
      .then((dto) => {
        if (cancelled) return;
        const parsed = parseStoredDeploymentLogs(dto.logs, dto.startedAt);
        const merged: StreamLine[] = [];
        const seen = new Set<string>();
        for (const item of parsed) {
          const sig = `${item.timestamp}|${item.stream}|${item.message}`;
          if (!seen.has(sig)) {
            seen.add(sig);
            merged.push(item);
          }
        }
        seenSignaturesRef.current = seen;
        setLines((current) => {
          const next = [...merged];
          for (const live of current) {
            const sig = `${live.timestamp}|${live.stream}|${live.message}`;
            if (!seen.has(sig)) {
              seen.add(sig);
              next.push(live);
            }
          }
          return next.slice(-2500);
        });
        if (dto.status === 'success') {
          setPhase('success');
        } else if (dto.status === 'failed' || dto.status === 'cancelled') {
          setPhase('failed');
          setError(dto.error ?? 'Deployment failed');
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, trackedDeploymentId]);

  // Detect completion when attached after a refresh (no local HTTP mutation in flight)
  React.useEffect(() => {
    if (
      !open ||
      !trackedDeploymentId ||
      localMutatingRef.current ||
      serverActiveDeploy?.deploymentId === trackedDeploymentId ||
      phase !== 'running'
    ) {
      return;
    }
    let cancelled = false;
    void api.deployments
      .get(trackedDeploymentId)
      .then((dto) => {
        if (cancelled) return;
        const parsed = parseStoredDeploymentLogs(dto.logs, dto.startedAt);
        if (parsed.length > 0) {
          setLines(parsed.slice(-2500));
        }
        if (dto.status === 'success') {
          setPhase('success');
        } else if (dto.status === 'failed' || dto.status === 'cancelled') {
          setPhase('failed');
          setError(dto.error ?? 'Deployment failed');
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, trackedDeploymentId, serverActiveDeploy?.deploymentId, phase]);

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
      if (trackedDeploymentId && event.deploymentId !== trackedDeploymentId) return;
      const sig = `${event.timestamp}|${event.stream}|${event.message}`;
      if (seenSignaturesRef.current.has(sig)) return;
      seenSignaturesRef.current.add(sig);
      if (!trackedDeploymentId) {
        setTrackedDeploymentId(event.deploymentId);
      }
      setLines((current) => [
        ...current.slice(-2500),
        { stream: event.stream, message: event.message, timestamp: event.timestamp },
      ]);
    });
    return unsubscribe;
  }, [open, project.id, subscribeDeploymentLogs, trackedDeploymentId]);

  React.useEffect(() => {
    if (phase === 'running' && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lines, phase]);

  const startDeployment = async () => {
    if (serverActiveDeploy) {
      setShowOptions(false);
      setPhase('running');
      setTrackedDeploymentId(serverActiveDeploy.deploymentId);
      return;
    }
    localMutatingRef.current = true;
    setPhase('running');
    setError(null);
    setLines([]);
    seenSignaturesRef.current = new Set();
    setShowOptions(false);
    try {
      const request: DeployRequest = {
        ...(project.sourceType === 'git' && force ? { force: true } : {}),
        ...(project.sourceType === 'git' && preserveEnv && backupFiles.length > 0
          ? { preserveEnv: true }
          : {}),
        ...(project.sourceType === 'git' && commitHash ? { commitHash } : {}),
        runnerIds: selectedRunners.map((r) => r.id),
      };
      const result = await deploy.mutateAsync({ projectId: project.id, ...request });
      setTrackedDeploymentId(result.id);
      setPhase('success');
    } catch (deploymentError) {
      if (
        deploymentError instanceof ApiError &&
        deploymentError.status === 409 &&
        deploymentError.details &&
        typeof deploymentError.details === 'object' &&
        'deploymentId' in deploymentError.details
      ) {
        const existingId = String(
          (deploymentError.details as { deploymentId: string }).deploymentId,
        );
        localMutatingRef.current = false;
        setTrackedDeploymentId(existingId);
        setPhase('running');
        setError(null);
        return;
      }
      setPhase('failed');
      setError(
        deploymentError instanceof ApiError || deploymentError instanceof Error
          ? deploymentError.message
          : 'Deployment failed',
      );
    } finally {
      localMutatingRef.current = false;
    }
  };

  const isRunning = phase === 'running';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl gap-0 p-0">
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
                        Back up marked files
                      </Label>
                      <p className="mt-0.5 text-[11px] text-subtle">
                        {backupFiles.length > 0
                          ? `Back up ${backupFiles.length} marked file${backupFiles.length === 1 ? '' : 's'} before checkout, restore after deploy, and clean up backups.`
                          : 'No files marked for backup yet. Mark files in the Files tab.'}
                      </p>
                    </div>
                    <Switch
                      checked={preserveEnv && backupFiles.length > 0}
                      onCheckedChange={setPreserveEnv}
                      disabled={backupFiles.length === 0}
                    />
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
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2">
                  {phase === 'running' ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
                  ) : phase === 'success' ? (
                    <div className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-success/15">
                      <Check className="h-3 w-3 text-success" />
                    </div>
                  ) : (
                    <div className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-danger/15">
                      <X className="h-3 w-3 text-danger" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-ink">
                      {phase === 'running'
                        ? serverActiveDeploy && serverActiveDeploy.step > 0
                          ? `Deployment in progress (Step ${serverActiveDeploy.step}/${serverActiveDeploy.totalSteps})`
                          : 'Deployment in progress'
                        : phase === 'success'
                          ? 'Deployment completed'
                          : 'Deployment failed'}
                    </div>
                    {phase === 'running' && serverActiveDeploy?.stepMessage ? (
                      <div className="truncate font-mono text-[10px] text-subtle">
                        {serverActiveDeploy.stepMessage}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="shrink-0 font-mono text-[9.5px] uppercase tracking-[0.08em] text-subtle">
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
                      data-type={line.stream}
                      className="terminal-line"
                    >
                      <span className="terminal-time text-[10.5px] text-subtle/65">
                        {new Date(line.timestamp).toLocaleTimeString([], {
                          hour12: false,
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                      <span className="terminal-kind">
                        <span
                          className={cn(
                            'inline-flex w-[50px] items-center justify-center rounded-[3px] border px-1 py-0 font-mono text-[8.5px] font-medium uppercase leading-[15px] tracking-[0.05em]',
                            STREAM_BADGE_CLASSES[line.stream],
                          )}
                        >
                          {line.stream}
                        </span>
                      </span>
                      <span className="whitespace-pre-wrap break-words">{line.message}</span>
                    </div>
                  ))
                )}
              </div>
              <p className="text-[10.5px] leading-5 text-subtle">
                Deployment continues on the server even if you close this dialog or refresh the page.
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
                disabled={
                  Boolean(serverActiveDeploy) ||
                  (runners.length > 0 && selectedRunnerIds.size === 0)
                }
              >
                <Rocket className="h-3.5 w-3.5" />
                {commitHash ? 'Redeploy commit' : 'Start deployment'}
              </Button>
            </>
          ) : isRunning ? (
            <div className="flex w-full items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] text-subtle">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
                Live deployment progress synced with server.
              </div>
              <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
                Hide
              </Button>
            </div>
          ) : (
            <>
              {phase === 'failed' && !serverActiveDeploy ? (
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
