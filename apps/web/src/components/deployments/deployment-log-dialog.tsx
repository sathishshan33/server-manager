import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { GitCommitHorizontal, Loader2, RotateCcw } from 'lucide-react';
import type { DeploymentDto, LogType } from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { DeploymentStatusBadge } from '@/components/deployments/deployment-status';
import { useRealtime } from '@/hooks/use-realtime';
import { api } from '@/lib/api';
import { cn, compactHash, relativeTime } from '@/lib/utils';

interface Line {
  stream: LogType;
  message: string;
  timestamp: string;
}

type StreamFilter = 'all' | LogType;

const STREAM_BADGE_CLASSES: Record<LogType, string> = {
  stdout: 'border-line-strong/80 bg-white/[0.03] text-muted',
  stderr: 'border-danger/35 bg-danger/[0.12] text-danger',
  system: 'border-info/35 bg-info/[0.10] text-info',
};

export function parseStoredDeploymentLogs(raw: string | undefined, fallbackTimestamp?: string): Line[] {
  if (!raw) return [];
  const lines: Line[] = [];
  let lastTimestamp = fallbackTimestamp ?? new Date().toISOString();
  let lastStream: LogType = 'system';
  for (const line of raw.split('\n')) {
    if (!line) continue;
    const match = line.match(/^\[(.*?)\] \[(stdout|stderr|system)\] (.*)$/);
    if (match && match[1] && match[2] && match[3] !== undefined) {
      lastTimestamp = match[1];
      lastStream = match[2] as LogType;
      lines.push({
        timestamp: lastTimestamp,
        stream: lastStream,
        message: match[3],
      });
    } else {
      lines.push({ timestamp: lastTimestamp, stream: lastStream, message: line });
    }
  }
  return lines;
}

export function DeploymentLogDialog({
  deploymentId,
  open,
  onOpenChange,
  onRedeploy,
}: {
  deploymentId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRedeploy?: (deployment: DeploymentDto) => void;
}) {
  const { subscribeDeploymentLogs } = useRealtime();
  const [lines, setLines] = React.useState<Line[]>([]);
  const [streamFilter, setStreamFilter] = React.useState<StreamFilter>('all');
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const seenLiveRef = React.useRef(new Set<string>());

  const query = useQuery({
    queryKey: ['deployment-detail', deploymentId],
    queryFn: () => api.deployments.get(deploymentId as string),
    enabled: Boolean(deploymentId) && open,
    staleTime: 0,
    refetchInterval: (q) => {
      const status = q.state.data?.status;
      return status === 'running' || status === 'queued' ? 2_500 : false;
    },
  });

  const deployment = query.data;

  React.useEffect(() => {
    if (!open) {
      setStreamFilter('all');
      seenLiveRef.current = new Set();
      return;
    }
    const parsed = parseStoredDeploymentLogs(deployment?.logs, deployment?.startedAt);
    seenLiveRef.current = new Set(
      parsed.map((item) => `${item.timestamp}|${item.stream}|${item.message}`),
    );
    setLines(parsed);
  }, [open, deployment?.id, deployment?.logs, deployment?.startedAt]);

  React.useEffect(() => {
    if (!open || !deploymentId || !deployment?.projectId) return;
    const unsubscribe = subscribeDeploymentLogs(deployment.projectId, (event) => {
      if (event.deploymentId !== deploymentId) return;
      const sig = `${event.timestamp}|${event.stream}|${event.message}`;
      if (seenLiveRef.current.has(sig)) return;
      seenLiveRef.current.add(sig);
      setLines((current) => [
        ...current.slice(-3000),
        {
          stream: event.stream,
          message: event.message,
          timestamp: event.timestamp,
        },
      ]);
    });
    return unsubscribe;
  }, [deployment?.projectId, deploymentId, open, subscribeDeploymentLogs]);

  React.useEffect(() => {
    if (
      open &&
      (deployment?.status === 'running' || deployment?.status === 'queued') &&
      scrollRef.current
    ) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [lines, open, deployment?.status]);

  const filteredLines = React.useMemo(() => {
    if (streamFilter === 'all') return lines;
    return lines.filter((line) => line.stream === streamFilter);
  }, [lines, streamFilter]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl gap-0 p-0">
        <DialogHeader className="pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>Deployment log</DialogTitle>
            {deployment ? <DeploymentStatusBadge status={deployment.status} /> : null}
          </div>
          <DialogDescription>
            {deployment
              ? `${deployment.projectName ?? 'Project'} · ${deployment.trigger} deploy · ${relativeTime(
                  deployment.startedAt,
                )}${deployment.durationMs ? ` · ${(deployment.durationMs / 1000).toFixed(1)}s` : ''}`
              : 'Loading deployment…'}
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-[240px] p-5">
          {query.isPending ? (
            <div className="flex items-center gap-2 py-8 text-[11.5px] text-subtle">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading deployment…
            </div>
          ) : query.isError ? (
            <div className="rounded-md border border-danger/25 bg-danger/[0.06] px-3 py-2.5 text-[11.5px] text-danger">
              Could not load this deployment.
            </div>
          ) : (
            <>
              {deployment?.error ? (
                <div className="mb-3 rounded-md border border-danger/25 bg-danger/[0.06] px-3 py-2.5 text-[11px] text-danger/90">
                  {deployment.error}
                </div>
              ) : null}
              <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-line bg-[#0a0c0f] px-3 py-2 font-mono text-[10px] text-subtle">
                <span className="inline-flex items-center gap-1 text-muted">
                  <GitCommitHorizontal className="h-3 w-3" />
                  {compactHash(deployment?.commitHash)}
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {deployment?.commitMessage ?? 'No commit message'}
                </span>
                <span>{deployment?.branch}</span>
                <Select
                  value={streamFilter}
                  onValueChange={(value) => setStreamFilter(value as StreamFilter)}
                >
                  <SelectTrigger className="h-6 w-[108px] border-line bg-[#080a0c] px-2 text-[10px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All output</SelectItem>
                    <SelectItem value="stdout">stdout</SelectItem>
                    <SelectItem value="stderr">stderr</SelectItem>
                    <SelectItem value="system">system</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div
                ref={scrollRef}
                className="terminal-surface h-[380px] overflow-y-auto rounded-lg border border-line py-2"
              >
                {filteredLines.length === 0 ? (
                  <div className="px-4 py-3 font-mono text-[10.5px] text-subtle">
                    {lines.length === 0
                      ? 'No deployment output recorded.'
                      : 'No lines match this log type.'}
                  </div>
                ) : (
                  filteredLines.map((line, index) => (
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
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          {deployment &&
          onRedeploy &&
          deployment.status !== 'running' &&
          deployment.status !== 'queued' ? (
            <Button
              onClick={() => {
                onOpenChange(false);
                onRedeploy(deployment);
              }}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Redeploy commit
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
