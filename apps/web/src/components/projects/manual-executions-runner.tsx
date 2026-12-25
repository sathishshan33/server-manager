import * as React from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Loader2, Play, XCircle } from 'lucide-react';
import type { ManualExecutionRunResult, ProjectDto } from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import { useRunManualExecution } from '@/hooks/use-project-actions';
import { cn } from '@/lib/utils';

export function ManualExecutionsRunner({ project }: { project: ProjectDto }) {
  const runMutation = useRunManualExecution();
  const [runningId, setRunningId] = React.useState<string | null>(null);
  const [results, setResults] = React.useState<Record<string, ManualExecutionRunResult>>({});
  const [expandedId, setExpandedId] = React.useState<string | null>(null);

  const manualExecutions = project.manualExecutions ?? [];
  if (manualExecutions.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-line px-3.5 py-4 text-center text-[11px] text-subtle">
        No manual executions configured. Add them in the Configuration tab.
      </div>
    );
  }

  const handleRun = async (executionId: string) => {
    setRunningId(executionId);
    try {
      const result = await runMutation.mutateAsync({
        projectId: project.id,
        executionId,
      });
      setResults((current) => ({ ...current, [executionId]: result }));
      setExpandedId(executionId);
    } catch {
      // Error toast is handled by the mutation hook.
    } finally {
      setRunningId((current) => (current === executionId ? null : current));
    }
  };

  return (
    <div className="space-y-1.5">
      {manualExecutions.map((execution, index) => {
        const isRunning = runningId === execution.id;
        const result = results[execution.id];
        const isExpanded = expandedId === execution.id;
        const hasOutput = Boolean(result && (result.output.trim() || result.error));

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
                  {result ? (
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

            {result && isExpanded ? (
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
                {result.output.trim() ? (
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
