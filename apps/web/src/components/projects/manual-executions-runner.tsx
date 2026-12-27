import * as React from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Loader2, Play, XCircle } from 'lucide-react';
import type { LogType, ManualExecutionRunResult, ProjectDto } from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import { useRunManualExecution } from '@/hooks/use-project-actions';
import { useActiveTasks } from '@/hooks/use-queries';
import { cn } from '@/lib/utils';

const LOG_BADGE_CLASSES: Record<LogType, string> = {
  stdout: 'border-line-strong/80 bg-white/[0.03] text-muted',
  stderr: 'border-danger/35 bg-danger/[0.12] text-danger',
  system: 'border-info/35 bg-info/[0.10] text-info',
};

export function ManualExecutionsRunner({ project }: { project: ProjectDto }) {
  const runMutation = useRunManualExecution();
  const activeTasks = useActiveTasks();
  const [localRunningId, setLocalRunningId] = React.useState<string | null>(null);
  const [localResults, setLocalResults] = React.useState<
    Record<string, ManualExecutionRunResult>
  >({});
  const [expandedId, setExpandedId] = React.useState<string | null>(null);

  const serverActive = React.useMemo(
    () =>
      activeTasks.data?.manualExecutions.find((task) => task.projectId === project.id) ?? null,
    [activeTasks.data?.manualExecutions, project.id],
  );
  const serverResults = activeTasks.data?.recentManualResults[project.id];

  const runningId = serverActive?.executionId ?? localRunningId;

  // Automatically expand an execution that is actively running on the server after refresh
  React.useEffect(() => {
    if (serverActive?.executionId) {
      setExpandedId((current) => current ?? serverActive.executionId);
    }
  }, [serverActive?.executionId]);

  const manualExecutions = project.manualExecutions ?? [];
  if (manualExecutions.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-line px-3.5 py-4 text-center text-[11px] text-subtle">
        No manual executions configured. Add them in the Configuration tab.
      </div>
    );
  }

  const handleRun = async (executionId: string) => {
    if (runningId !== null) return;
    setLocalRunningId(executionId);
    setExpandedId(executionId);
    try {
      const result = await runMutation.mutateAsync({
        projectId: project.id,
        executionId,
      });
      setLocalResults((current) => ({ ...current, [executionId]: result }));
      setExpandedId(executionId);
    } catch {
      // Error toast is handled by the mutation hook.
    } finally {
      setLocalRunningId((current) => (current === executionId ? null : current));
    }
  };

  return (
    <div className="space-y-1.5">
      {manualExecutions.map((execution, index) => {
        const isRunning = runningId === execution.id;
        const liveLogs =
          serverActive?.executionId === execution.id ? serverActive.logs : null;
        const result = localResults[execution.id] ?? serverResults?.[execution.id];
        const isExpanded = expandedId === execution.id;
        const hasOutput = Boolean(
          (isRunning && liveLogs && liveLogs.length > 0) ||
            (result && ((result.logs && result.logs.length > 0) || result.output.trim() || result.error)),
        );

        return (
          <div
            key={execution.id}
            className="rounded border border-line bg-[#080a0c] px-2.5 py-2"
          >
            <div className="flex items-center gap-2">
              <span className="shrink-0 font-mono text-[9px] text-subtle">
                {String(index + 1).padStart(2, '0')}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[10.5px] font-medium text-muted">
                    {execution.label}
                  </span>
                  {isRunning ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded border border-warning/30 bg-warning/10 px-1 font-mono text-[8.5px] text-warning">
                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      running
                    </span>
                  ) : result ? (
                    result.status === 'success' ? (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-success/30 bg-success/10 px-1 font-mono text-[8.5px] text-success">
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        {(result.durationMs / 1000).toFixed(1)}s
                      </span>
                    ) : (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded border border-danger/30 bg-danger/10 px-1 font-mono text-[8.5px] text-danger">
                        <XCircle className="h-2.5 w-2.5" />
                        failed
                      </span>
                    )
                  ) : null}
                </div>
                <code className="mt-0.5 block overflow-x-auto whitespace-nowrap font-mono text-[10px] text-subtle">
                  {execution.command}
                </code>
                {execution.workingDirectory ? (
                  <div className="mt-0.5 truncate font-mono text-[9px] text-subtle/70">
                    in /{execution.workingDirectory}
                  </div>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {hasOutput ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setExpandedId(isExpanded ? null : execution.id)}
                    aria-label={isExpanded ? 'Hide output' : 'Show output'}
                    title={isExpanded ? 'Hide output' : 'Show output'}
                  >
                    {isExpanded ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-[10.5px]"
                  disabled={runningId !== null}
                  onClick={() => void handleRun(execution.id)}
                >
                  {isRunning ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Running
                    </>
                  ) : (
                    <>
                      <Play className="h-3 w-3" />
                      Run
                    </>
                  )}
                </Button>
              </div>
            </div>

            {isExpanded && isRunning ? (
              <div className="mt-2 rounded border border-warning/25 bg-black/50 px-2.5 py-2 font-mono text-[10px]">
                <div className="mb-1 flex items-center justify-between text-[9px] text-warning">
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    Execution in progress…
                  </span>
                  {serverActive?.startedAt ? (
                    <span className="text-subtle">
                      started {new Date(serverActive.startedAt).toLocaleTimeString()}
                    </span>
                  ) : null}
                </div>
                {liveLogs && liveLogs.length > 0 ? (
                  <div className="max-h-48 space-y-0.5 overflow-auto">
                    {liveLogs.map((line, lineIdx) => (
                      <div
                        key={`${line.timestamp}-${lineIdx}`}
                        className="flex items-baseline gap-2 leading-relaxed"
                      >
                        <span
                          className={cn(
                            'inline-flex w-[44px] shrink-0 items-center justify-center rounded-[3px] border px-1 py-0 text-[8px] uppercase leading-[14px]',
                            LOG_BADGE_CLASSES[line.type],
                          )}
                        >
                          {line.type}
                        </span>
                        <span
                          className={cn(
                            'whitespace-pre-wrap break-all',
                            line.type === 'stderr'
                              ? 'text-danger/90'
                              : line.type === 'system'
                                ? 'text-info/85'
                                : 'text-muted',
                          )}
                        >
                          {line.message}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-subtle">Waiting for command output…</div>
                )}
              </div>
            ) : result && isExpanded ? (
              <div
                className={cn(
                  'mt-2 rounded border px-2.5 py-2 font-mono text-[10px]',
                  result.status === 'success'
                    ? 'border-line bg-black/50 text-muted'
                    : 'border-danger/25 bg-danger/[0.04] text-danger/90',
                )}
              >
                <div className="mb-1 flex items-center justify-between text-[9px] text-subtle">
                  <span>
                    {result.status === 'success' ? 'Succeeded' : 'Failed'}
                    {result.exitCode !== null ? ` · exit ${result.exitCode}` : ''}
                    {` · ${(result.durationMs / 1000).toFixed(1)}s`}
                  </span>
                  <span>{new Date(result.completedAt).toLocaleTimeString()}</span>
                </div>
                {result.error ? (
                  <div className="mb-1 text-danger">{result.error}</div>
                ) : null}
                {result.logs && result.logs.length > 0 ? (
                  <div className="max-h-48 space-y-0.5 overflow-auto">
                    {result.logs.map((line, lineIdx) => (
                      <div
                        key={`${line.timestamp}-${lineIdx}`}
                        className="flex items-baseline gap-2 leading-relaxed"
                      >
                        <span
                          className={cn(
                            'inline-flex w-[44px] shrink-0 items-center justify-center rounded-[3px] border px-1 py-0 text-[8px] uppercase leading-[14px]',
                            LOG_BADGE_CLASSES[line.type],
                          )}
                        >
                          {line.type}
                        </span>
                        <span
                          className={cn(
                            'whitespace-pre-wrap break-all',
                            line.type === 'stderr'
                              ? 'text-danger/90'
                              : line.type === 'system'
                                ? 'text-info/85'
                                : 'text-muted',
                          )}
                        >
                          {line.message}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : result.output.trim() ? (
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all leading-relaxed text-muted">
                    {result.output}
                  </pre>
                ) : (
                  <div className="text-subtle">No output.</div>
                )}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
