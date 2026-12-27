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
import type { LogEntry, LogType, ProjectRunner } from '@server-manager/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useRealtime } from '@/hooks/use-realtime';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';

type TypeFilter = 'all' | LogType;

const MAX_DISPLAY_ENTRIES = 5_000;

interface DisplayLog {
  key: string;
  id?: number;
  order: number;
  projectId: string;
  sessionId: string | null;
  runnerId: string | null;
  runnerLabel: string | null;
  type: LogType;
  message: string;
  timestamp: string;
  timestampMs: number;
}

const TYPE_FILTERS: Array<{ value: TypeFilter; label: string }> = [
  { value: 'all', label: 'All output' },
  { value: 'stdout', label: 'stdout' },
  { value: 'stderr', label: 'stderr' },
  { value: 'system', label: 'system' },
];

const TYPE_BADGE_CLASSES: Record<LogType, string> = {
  stdout: 'border-line-strong/80 bg-white/[0.03] text-muted',
  stderr: 'border-danger/35 bg-danger/[0.12] text-danger',
  system: 'border-info/35 bg-info/[0.10] text-info',
};

function normalizeLogType(raw: unknown): LogType {
  if (raw === 'stderr' || raw === 'system') return raw;
  return 'stdout';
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

function compareDisplayLogs(left: DisplayLog, right: DisplayLog): number {
  if (left.timestampMs !== right.timestampMs) {
    return left.timestampMs - right.timestampMs;
  }
  if (left.id !== undefined && right.id !== undefined && left.id !== right.id) {
    return left.id - right.id;
  }
  return left.order - right.order;
}

export function LogViewer({
  projectId,
  projectName,
  runners,
  className,
  heightClassName = 'h-[520px]',
  compact = false,
}: {
  projectId: string;
  projectName?: string;
  runners?: ProjectRunner[];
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
  const [debouncedSearch, setDebouncedSearch] = React.useState('');
  const [follow, setFollow] = React.useState(true);
  const [newLines, setNewLines] = React.useState(0);
  const [clearedAt, setClearedAt] = React.useState<number | null>(null);
  const [knownRunners, setKnownRunners] = React.useState<Map<string, string>>(new Map());

  const scrollRef = React.useRef<HTMLDivElement>(null);
  const seenKeysRef = React.useRef(new Set<string>());
  const orderCounterRef = React.useRef(0);
  const followRef = React.useRef(follow);

  React.useEffect(() => {
    followRef.current = follow;
  }, [follow]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [search]);

  const toDisplay = React.useCallback((entry: LogEntry, fallbackIndex?: number): DisplayLog => {
    const type = normalizeLogType(entry.type);
    const parsedTime = Date.parse(entry.timestamp);
    const timestampMs = Number.isNaN(parsedTime) ? 0 : parsedTime;
    orderCounterRef.current += 1;
    const key =
      typeof entry.id === 'number'
        ? `id:${entry.id}`
        : `legacy:${entry.timestamp}|${entry.sessionId ?? ''}|${entry.runnerId ?? ''}|${type}|${
            fallbackIndex ?? orderCounterRef.current
          }|${entry.message}`;
    return {
      key,
      id: entry.id,
      order: orderCounterRef.current,
      projectId: entry.projectId,
      sessionId: entry.sessionId,
      runnerId: entry.runnerId ?? null,
      runnerLabel: entry.runnerLabel ?? null,
      type,
      message: entry.message,
      timestamp: entry.timestamp,
      timestampMs,
    };
  }, []);

  const queryParams = React.useMemo(
    () => ({
      limit: 1000,
      types: typeFilter === 'all' ? undefined : typeFilter,
      runnerId: runnerFilter === 'all' ? undefined : runnerFilter,
      search: debouncedSearch || undefined,
    }),
    [typeFilter, runnerFilter, debouncedSearch],
  );

  const history = useQuery({
    queryKey: [
      'project-logs',
      projectId,
      queryParams.types ?? 'all',
      queryParams.runnerId ?? 'all',
      queryParams.search ?? '',
    ],
    queryFn: () => api.projects.logs(projectId, queryParams),
    staleTime: 0,
    refetchOnMount: 'always',
  });

  React.useEffect(() => {
    setEntries([]);
    setNextCursor(null);
    setClearedAt(null);
    setRunnerFilter('all');
    setFollow(true);
    setNewLines(0);
    setKnownRunners(new Map());
    seenKeysRef.current = new Set();
    orderCounterRef.current = 0;
  }, [projectId]);

  // Reset pagination view cleanly when server-side filter parameters change
  React.useEffect(() => {
    setEntries([]);
    setNextCursor(null);
    seenKeysRef.current = new Set();
  }, [queryParams.types, queryParams.runnerId, queryParams.search]);

  React.useEffect(() => {
    if (!history.data) return;
    const initial = history.data.logs.map((entry, idx) => toDisplay(entry, idx));

    setKnownRunners((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const item of initial) {
        if (item.runnerId) {
          const label = item.runnerLabel || item.runnerId.slice(0, 8);
          if (next.get(item.runnerId) !== label) {
            next.set(item.runnerId, label);
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });

    setEntries((current) => {
      const merged = new Map<string, DisplayLog>();
      for (const entry of initial) merged.set(entry.key, entry);
      for (const entry of current) {
        if (!merged.has(entry.key)) merged.set(entry.key, entry);
      }
      const sorted = [...merged.values()].sort(compareDisplayLogs);
      const trimmed = sorted.slice(-MAX_DISPLAY_ENTRIES);
      seenKeysRef.current = new Set(trimmed.map((entry) => entry.key));
      return trimmed;
    });
    setNextCursor(history.data.nextCursor);
  }, [history.data, toDisplay]);

  React.useEffect(() => {
    const unsubscribe = subscribeLogs(projectId, (entry) => {
      const display = toDisplay(entry);
      if (display.runnerId) {
        const label = display.runnerLabel || display.runnerId.slice(0, 8);
        setKnownRunners((prev) => {
          if (prev.get(display.runnerId!) === label) return prev;
          const next = new Map(prev);
          next.set(display.runnerId!, label);
          return next;
        });
      }
      if (seenKeysRef.current.has(display.key)) return;
      seenKeysRef.current.add(display.key);

      setEntries((current) => {
        const next = [...current, display];
        if (next.length > MAX_DISPLAY_ENTRIES) {
          const removed = next.splice(0, next.length - MAX_DISPLAY_ENTRIES);
          for (const old of removed) seenKeysRef.current.delete(old.key);
        }
        return next;
      });
      if (!followRef.current) setNewLines((count) => count + 1);
    });
    return unsubscribe;
  }, [projectId, subscribeLogs, toDisplay]);

  React.useEffect(() => {
    if (!follow) return;
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    setNewLines(0);
  }, [entries, follow]);

  const runnerOptions = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const configured of runners ?? []) {
      map.set(configured.id, configured.label || configured.id.slice(0, 8));
    }
    for (const [id, label] of knownRunners.entries()) {
      if (!map.has(id)) map.set(id, label);
    }
    return [...map.entries()].map(([id, label]) => ({ id, label }));
  }, [runners, knownRunners]);

  const visibleBase = React.useMemo(() => {
    const needle = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (clearedAt !== null && entry.timestampMs < clearedAt) return false;
      if (runnerFilter !== 'all' && entry.runnerId !== runnerFilter) return false;
      if (needle && !entry.message.toLowerCase().includes(needle)) return false;
      return true;
    });
  }, [entries, runnerFilter, search, clearedAt]);

  const filtered = React.useMemo(() => {
    if (typeFilter === 'all') return visibleBase;
    return visibleBase.filter((entry) => entry.type === typeFilter);
  }, [visibleBase, typeFilter]);

  const counts = React.useMemo(() => {
    const result = { stdout: 0, stderr: 0, system: 0 };
    for (const entry of visibleBase) {
      result[entry.type] += 1;
    }
    return result;
  }, [visibleBase]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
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
    seenKeysRef.current = new Set();
  };

  const loadOlder = async () => {
    if (!nextCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const older = await api.projects.logs(projectId, {
        limit: 500,
        before: nextCursor,
        types: queryParams.types,
        runnerId: queryParams.runnerId,
        search: queryParams.search,
      });
      const mapped = older.logs.map((entry, idx) => toDisplay(entry, idx));
      setEntries((current) => {
        const merged = new Map<string, DisplayLog>();
        for (const item of mapped) merged.set(item.key, item);
        for (const item of current) {
          if (!merged.has(item.key)) merged.set(item.key, item);
        }
        const sorted = [...merged.values()].sort(compareDisplayLogs);
        seenKeysRef.current = new Set(sorted.map((item) => item.key));
        return sorted;
      });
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

        {runnerOptions.length > 1 || runnerFilter !== 'all' ? (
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
              {entries.length === 0 && typeFilter === 'all' && runnerFilter === 'all' && !search.trim()
                ? 'No output yet. Start the application to see live logs.'
                : 'No logs match this filter.'}
            </div>
          </div>
        ) : (
          filtered.map((entry) => (
            <div key={entry.key} data-type={entry.type} className="terminal-line">
              <span className="terminal-time text-[10.5px] text-subtle/65">
                {formatTime(entry.timestamp)}
              </span>
              <span className="terminal-kind">
                <span
                  className={cn(
                    'inline-flex w-[50px] items-center justify-center rounded-[3px] border px-1 py-0 font-mono text-[8.5px] font-medium uppercase leading-[15px] tracking-[0.05em]',
                    TYPE_BADGE_CLASSES[entry.type],
                  )}
                >
                  {entry.type}
                </span>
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
        <button
          type="button"
          onClick={() => setTypeFilter((cur) => (cur === 'stdout' ? 'all' : 'stdout'))}
          className={cn(
            'transition-colors hover:text-ink',
            typeFilter === 'stdout' ? 'font-semibold text-ink underline' : 'text-subtle/70',
          )}
        >
          out {counts.stdout}
        </button>
        <button
          type="button"
          onClick={() => setTypeFilter((cur) => (cur === 'stderr' ? 'all' : 'stderr'))}
          className={cn(
            'transition-colors hover:text-danger',
            typeFilter === 'stderr' ? 'font-semibold text-danger underline' : 'text-danger/70',
          )}
        >
          err {counts.stderr}
        </button>
        <button
          type="button"
          onClick={() => setTypeFilter((cur) => (cur === 'system' ? 'all' : 'system'))}
          className={cn(
            'transition-colors hover:text-info',
            typeFilter === 'system' ? 'font-semibold text-info underline' : 'text-info/75',
          )}
        >
          sys {counts.system}
        </button>
        {nextCursor ? (
          <button
            type="button"
            onClick={() => void loadOlder()}
            disabled={loadingOlder}
            className="ml-auto inline-flex items-center gap-1 text-[9px] text-muted hover:text-accent disabled:opacity-50"
          >
            {loadingOlder ? (
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
            ) : (
              <ArrowDownToLine className="h-2.5 w-2.5 rotate-180" />
            )}
            load older
          </button>
        ) : null}
        {!follow ? (
          <button
            type="button"
            onClick={jumpToLive}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-[4px] border border-accent/20 bg-accent/[0.08] px-2 py-0.5 text-[9px] text-accent',
              !nextCursor && 'ml-auto',
            )}
          >
            <span className="h-1 w-1 rounded-full bg-accent" />
            {newLines > 0 ? `${newLines} new · ` : ''}jump to live
          </button>
        ) : (
          <span className={cn('flex items-center gap-1 text-[9px] text-success/70', !nextCursor && 'ml-auto')}>
            <span className="h-1 w-1 rounded-full bg-success" /> following
          </span>
        )}
      </div>
    </div>
  );
}
