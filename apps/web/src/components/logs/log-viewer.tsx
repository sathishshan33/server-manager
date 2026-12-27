import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownToLine,
  Download,
  Eraser,
  Loader2,
  Pause,
  Play,
  Radio,
  Search,
  TerminalSquare,
} from 'lucide-react';
import type { LogEntry, LogType } from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useRealtime } from '@/hooks/use-realtime';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

type TypeFilter = 'all' | LogType;

interface DisplayLog {
  key: string;
  id?: number;
  projectId: string;
  sessionId: string | null;
  runnerId?: string | null;
  runnerLabel?: string | null;
  type: LogType;
  message: string;
  timestamp: string;
}

const TYPE_FILTERS: Array<{ value: TypeFilter; label: string }> = [
  { value: 'all', label: 'All output' },
  { value: 'stdout', label: 'stdout' },
  { value: 'stderr', label: 'stderr' },
  { value: 'system', label: 'system' },
];

function toDisplay(entry: LogEntry): DisplayLog {
  return {
    key: `${entry.timestamp}|${entry.runnerId ?? ''}|${entry.type}|${entry.message}`,
    id: entry.id,
    projectId: entry.projectId,
    sessionId: entry.sessionId,
    runnerId: entry.runnerId ?? null,
    runnerLabel: entry.runnerLabel ?? null,
    type: entry.type,
    message: entry.message,
    timestamp: entry.timestamp,
  };
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

export function LogViewer({
  projectId,
  projectName,
  className,
  heightClassName = 'h-[520px]',
  compact = false,
}: {
  projectId: string;
  projectName?: string;
  className?: string;
  heightClassName?: string;
  compact?: boolean;
}) {
  const { subscribeLogs, connectionState } = useRealtime();
  const [entries, setEntries] = React.useState<DisplayLog[]>([]);
  const [loadingOlder, setLoadingOlder] = React.useState(false);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [typeFilter, setTypeFilter] = React.useState<TypeFilter>('all');
  const [runnerFilter, setRunnerFilter] = React.useState<string>('all');
  const [search, setSearch] = React.useState('');
  const [follow, setFollow] = React.useState(true);
  const [newLines, setNewLines] = React.useState(0);
  const [clearedAt, setClearedAt] = React.useState<number | null>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const seenRef = React.useRef(new Set<string>());
  const entryCountRef = React.useRef(0);
  const followRef = React.useRef(follow);
  React.useEffect(() => {
    followRef.current = follow;
  }, [follow]);

  const history = useQuery({
    queryKey: ['project-logs', projectId],
    queryFn: () => api.projects.logs(projectId, { limit: 1000 }),
    staleTime: 30_000,
  });

  React.useEffect(() => {
    setEntries([]);
    setNextCursor(null);
    setClearedAt(null);
    setRunnerFilter('all');
    setFollow(true);
    setNewLines(0);
    seenRef.current = new Set();
    entryCountRef.current = 0;
  }, [projectId]);

  React.useEffect(() => {
    if (!history.data) return;
    const initial = history.data.logs.map(toDisplay);
    setEntries((current) => {
      const merged = new Map<string, DisplayLog>();
      for (const entry of initial) merged.set(entry.key, entry);
      for (const entry of current) if (!merged.has(entry.key)) merged.set(entry.key, entry);
      const sorted = [...merged.values()].sort(
        (left, right) =>
          new Date(left.timestamp).getTime() - new Date(right.timestamp).getTime(),
      );
      return sorted.slice(-5000);
    });
    seenRef.current = new Set([
      ...seenRef.current,
      ...initial.map((entry) => entry.key),
    ]);
    entryCountRef.current = initial.length;
    setNextCursor(history.data.nextCursor);
  }, [history.data]);

  React.useEffect(() => {
    const unsubscribe = subscribeLogs(projectId, (entry) => {
      const display = toDisplay(entry);
      if (seenRef.current.has(display.key)) return;
      seenRef.current.add(display.key);
      entryCountRef.current += 1;
      setEntries((current) => {
        const next = [...current, display];
        if (next.length > 5000) next.splice(0, next.length - 5000);
        return next;
      });
      if (!followRef.current) setNewLines((count) => count + 1);
    });
    return unsubscribe;
  }, [projectId, subscribeLogs]);

  React.useEffect(() => {
    if (!follow) return;
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    setNewLines(0);
  }, [entries, follow]);

  const runnerOptions = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of entries) {
      if (entry.runnerId) {
        map.set(entry.runnerId, entry.runnerLabel || entry.runnerId.slice(0, 8));
      }
    }
    return [...map.entries()].map(([id, label]) => ({ id, label }));
  }, [entries]);

  const filtered = React.useMemo(() => {
    const needle = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (typeFilter !== 'all' && entry.type !== typeFilter) return false;
      if (runnerFilter !== 'all' && entry.runnerId !== runnerFilter) return false;
      if (needle && !entry.message.toLowerCase().includes(needle)) return false;
      if (clearedAt && new Date(entry.timestamp).getTime() < clearedAt) return false;
      return true;
    });
  }, [entries, typeFilter, runnerFilter, search, clearedAt]);

  const counts = React.useMemo(() => {
    const result = { stdout: 0, stderr: 0, system: 0 };
    for (const entry of entries) result[entry.type] += 1;
    return result;
  }, [entries]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const atBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    if (atBottom && !follow) {
      setFollow(true);
      setNewLines(0);
    } else if (!atBottom && follow) {
      setFollow(false);
    }
  };

  const jumpToLive = () => {
    setFollow(true);
    setNewLines(0);
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  };

  const clearDisplay = () => {
    setEntries([]);
    setClearedAt(Date.now());
    setNewLines(0);
    seenRef.current = new Set();
  };

  const loadOlder = async () => {
    if (!nextCursor) return;
    setLoadingOlder(true);
    try {
      const older = await api.projects.logs(projectId, {
        limit: 500,
        before: nextCursor,
      });
      const mapped = older.logs.map(toDisplay);
      seenRef.current = new Set([...seenRef.current, ...mapped.map((entry) => entry.key)]);
      setEntries((current) => [...mapped, ...current]);
      setNextCursor(older.nextCursor);
    } finally {
      setLoadingOlder(false);
    }
  };

  const downloadHref = api.projects.logsDownloadUrl(
    projectId,
    typeFilter === 'all' ? undefined : typeFilter,
  );

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-line bg-[#080a0c]',
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-[#0b0d10] px-3 py-2">
        <div className="mr-auto flex min-w-0 items-center gap-2">
          <TerminalSquare className="h-3.5 w-3.5 shrink-0 text-subtle" />
          <span className="truncate font-mono text-[10.5px] text-muted">
            {projectName ? `${projectName} / live.log` : 'live.log'}
          </span>
          <span
            className={cn(
              'flex items-center gap-1 rounded-[4px] border px-1.5 py-[1px] font-mono text-[8.5px] uppercase tracking-[0.06em]',
              connectionState === 'online'
                ? 'border-success/20 bg-success/[0.06] text-success/90'
                : 'border-warning/20 bg-warning/[0.06] text-warning/90',
            )}
          >
            <Radio className="h-2.5 w-2.5" />
            {connectionState === 'online' ? 'live' : 'offline'}
          </span>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-subtle" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search logs"
            className="h-7 w-[150px] border-line bg-[#0a0c0f] pl-7 text-[11px] sm:w-[190px]"
            aria-label="Search logs"
          />
        </div>

        <Select value={typeFilter} onValueChange={(value) => setTypeFilter(value as TypeFilter)}>
          <SelectTrigger className="h-7 w-[112px] border-line bg-[#0a0c0f] px-2 text-[10.5px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {TYPE_FILTERS.map((filter) => (
              <SelectItem key={filter.value} value={filter.value}>
                {filter.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {runnerOptions.length > 1 ? (
          <Select value={runnerFilter} onValueChange={setRunnerFilter}>
            <SelectTrigger className="h-7 w-[132px] border-line bg-[#0a0c0f] px-2 text-[10.5px]">
              <SelectValue placeholder="All runners" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All runners</SelectItem>
              {runnerOptions.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        <div className="flex items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={follow ? 'ghost' : 'secondary'}
                size="icon-sm"
                onClick={() => (follow ? setFollow(false) : jumpToLive())}
                aria-label={follow ? 'Pause scrolling' : 'Resume scrolling'}
              >
                {follow ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{follow ? 'Pause scrolling' : 'Resume scrolling'}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={clearDisplay} aria-label="Clear display">
                <Eraser className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Clear display</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" asChild aria-label="Download logs">
                <a href={downloadHref} download>
                  <Download className="h-3.5 w-3.5" />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Download logs</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={cn(
          'terminal-surface overflow-y-auto py-2 font-mono',
          heightClassName,
          compact && 'text-[10px]',
        )}
      >
        {history.isPending && entries.length === 0 ? (
          <div className="flex items-center gap-2 px-4 py-3 text-[11px] text-subtle">
            <Loader2 className="h-3 w-3 animate-spin" />
            Loading logs…
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <TerminalSquare className="mb-3 h-5 w-5 text-subtle/60" />
            <div className="font-sans text-[11.5px] text-subtle">
              {entries.length === 0 ? 'No output yet. Start the application to see live logs.' : 'No logs match this filter.'}
            </div>
          </div>
        ) : (
          filtered.map((entry) => (
            <div key={entry.key} data-type={entry.type} className="terminal-line">
              <span className="terminal-time text-subtle/55">{formatTime(entry.timestamp)}</span>
              <span
                className={cn(
                  'terminal-kind text-[9px] uppercase tracking-[0.06em]',
                  entry.type === 'stderr'
                    ? 'text-danger/70'
                    : entry.type === 'system'
                      ? 'text-info/50'
                      : 'text-subtle/50',
                )}
              >
                {entry.type}
              </span>
              <span className="whitespace-pre-wrap break-words">
                {entry.runnerLabel ? (
                  <span className="mr-1.5 inline-block rounded border border-accent/25 bg-accent/[0.08] px-1 py-0 font-mono text-[8.5px] leading-tight text-accent/90">
                    {entry.runnerLabel}
                  </span>
                ) : null}
                {entry.message}
              </span>
            </div>
          ))
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-[#0b0d10] px-3 py-1.5 font-mono text-[9px] text-subtle">
        <span>{filtered.length} lines</span>
        <span className="text-subtle/50">out {counts.stdout}</span>
        <span className="text-danger/60">err {counts.stderr}</span>
        <span className="text-info/60">sys {counts.system}</span>
        {nextCursor ? (
          <button
            type="button"
            onClick={() => void loadOlder()}
            className="ml-auto inline-flex items-center gap-1 text-[9px] text-muted hover:text-accent"
          >
            {loadingOlder ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <ArrowDownToLine className="h-2.5 w-2.5 rotate-180" />}
            load older
          </button>
        ) : null}
        {!follow ? (
          <button
            type="button"
            onClick={jumpToLive}
            className="inline-flex items-center gap-1.5 rounded-[4px] border border-accent/20 bg-accent/[0.08] px-2 py-0.5 text-[9px] text-accent"
          >
            <span className="h-1 w-1 rounded-full bg-accent" />
            {newLines > 0 ? `${newLines} new · ` : ''}jump to live
          </button>
        ) : (
          <span className="ml-auto flex items-center gap-1 text-[9px] text-success/70">
            <span className="h-1 w-1 rounded-full bg-success" /> following
          </span>
        )}
      </div>
    </div>
  );
}
