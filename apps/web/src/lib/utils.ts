import { clsx, type ClassValue } from 'clsx';
import { formatDistanceToNowStrict } from 'date-fns';
import { twMerge } from 'tailwind-merge';
import type { ProjectStatus } from '@server-manager/shared';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number, precision = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(exponent === 0 ? 0 : precision)} ${units[exponent]}`;
}

export function formatCpu(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0%';
  if (value < 10) return `${value.toFixed(1)}%`;
  return `${Math.round(value)}%`;
}

export function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '-';
  if (seconds < 60) return `${Math.max(0, Math.floor(seconds))}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
  if (seconds < 86_400) {
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  }
  return `${Math.floor(seconds / 86_400)}d ${Math.floor((seconds % 86_400) / 3600)}h`;
}

export function relativeTime(value: string | Date | null | undefined): string {
  if (!value) return '-';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '-';
  return `${formatDistanceToNowStrict(date, { addSuffix: true })}`;
}

export function absoluteTime(value: string | Date | null | undefined): string {
  if (!value) return '-';
  const date = typeof value === 'string' ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
}

export function compactHash(hash: string | null | undefined): string {
  return hash ? hash.slice(0, 8) : '-';
}

export function repositoryLabel(url: string): string {
  return url
    .replace(/^https?:\/\//, '')
    .replace(/^ssh:\/\//, '')
    .replace(/^git@([^:]+):/, '$1/')
    .replace(/\.git$/, '')
    .replace(/\/$/, '');
}

export const STATUS_META: Record<
  ProjectStatus,
  { label: string; dot: string; text: string; bg: string; border: string }
> = {
  running: {
    label: 'Running',
    dot: 'bg-success shadow-[0_0_8px_rgba(94,234,212,0.55)]',
    text: 'text-success',
    bg: 'bg-success/10',
    border: 'border-success/25',
  },
  stopped: {
    label: 'Stopped',
    dot: 'bg-subtle',
    text: 'text-muted',
    bg: 'bg-white/[0.04]',
    border: 'border-line-strong',
  },
  starting: {
    label: 'Starting',
    dot: 'bg-warning animate-pulse',
    text: 'text-warning',
    bg: 'bg-warning/10',
    border: 'border-warning/25',
  },
  stopping: {
    label: 'Stopping',
    dot: 'bg-warning animate-pulse',
    text: 'text-warning',
    bg: 'bg-warning/10',
    border: 'border-warning/25',
  },
  crashed: {
    label: 'Crashed',
    dot: 'bg-danger shadow-[0_0_8px_rgba(248,113,113,0.45)]',
    text: 'text-danger',
    bg: 'bg-danger/10',
    border: 'border-danger/25',
  },
};

export function statusLabel(status: string): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export async function copyText(value: string): Promise<void> {
  await navigator.clipboard.writeText(value);
}

export function concatQuery(params: Record<string, string | number | boolean | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  const result = query.toString();
  return result ? `?${result}` : '';
}
