import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, statfsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DiskUsage } from '@server-manager/shared';
import { isLinux } from './process-identity.js';

const execFileAsync = promisify(execFile);

const CLOCK_TICKS = 100; // Linux USER_HZ is effectively always 100 for /proc.
const PAGE_SIZE = 4096;
const DISK_CACHE_MS = 15_000;
const SKIPPED_FILESYSTEMS = new Set([
  'autofs',
  'binfmt_misc',
  'bpf',
  'cgroup',
  'cgroup2',
  'configfs',
  'debugfs',
  'devpts',
  'devtmpfs',
  'efivarfs',
  'fusectl',
  'hugetlbfs',
  'mqueue',
  'nsfs',
  'proc',
  'pstore',
  'ramfs',
  'securityfs',
  'sysfs',
  'tmpfs',
  'tracefs',
]);

interface LsblkDevice {
  name?: string;
  type?: string;
  size?: string | number;
  fstype?: string | null;
  label?: string | null;
  mountpoint?: string | null;
  model?: string | null;
  children?: LsblkDevice[];
}

let diskCache: { at: number; disks: DiskUsage[] } = { at: 0, disks: [] };
let diskRefreshPromise: Promise<DiskUsage[]> | null = null;

export interface TreeMetrics {
  cpuPercent: number;
  memoryBytes: number;
  processCount: number;
}

interface ProcNode {
  pid: number;
  ppid: number;
  cpuTicks: number;
  rssBytes: number;
}

/** Normalize /proc CPU ticks across all cores into a 0-100% host CPU percentage. */
export function normalizeCpuPercent(
  cpuTicks: number,
  elapsedSeconds: number,
  cpuCount: number,
): number {
  const safeCores = Math.max(1, cpuCount);
  const safeElapsed = Math.max(0.05, elapsedSeconds);
  const raw = (cpuTicks / CLOCK_TICKS / safeElapsed / safeCores) * 100;
  const clamped = Math.min(100, Math.max(0, raw));
  return Math.round(clamped * 10) / 10;
}

/** Sample CPU/memory for a set of process trees using /proc. Linux only. */
export class LinuxProcessSampler {
  private previous = new Map<number, number>();
  private previousSampleAt = Date.now();

  async sample(roots: number[]): Promise<Map<number, TreeMetrics>> {
    const result = new Map<number, TreeMetrics>();
    if (!isLinux) {
      for (const root of roots) {
        result.set(root, { cpuPercent: 0, memoryBytes: 0, processCount: 0 });
      }
      return result;
    }

    const nodes = await readAllProcesses();
    const now = Date.now();
    const elapsedSeconds = Math.max(0.05, (now - this.previousSampleAt) / 1000);
    const children = new Map<number, ProcNode[]>();
    for (const node of nodes.values()) {
      const list = children.get(node.ppid) ?? [];
      list.push(node);
      children.set(node.ppid, list);
    }

    const current = new Map<number, number>();
    for (const root of roots) {
      let cpuTicks = 0;
      let memoryBytes = 0;
      let processCount = 0;
      const stack = [root];
      const seen = new Set<number>();
      while (stack.length > 0) {
        const pid = stack.pop();
        if (pid === undefined || seen.has(pid)) continue;
        seen.add(pid);
        const node = nodes.get(pid);
        if (!node) continue;
        processCount += 1;
        memoryBytes += node.rssBytes;
        const previousTicks = this.previous.get(pid);
        const delta = previousTicks === undefined ? 0 : Math.max(0, node.cpuTicks - previousTicks);
        cpuTicks += delta;
        current.set(pid, node.cpuTicks);
        for (const child of children.get(pid) ?? []) stack.push(child.pid);
      }
      const cpuPercent = normalizeCpuPercent(cpuTicks, elapsedSeconds, os.cpus().length);
      result.set(root, {
        cpuPercent,
        memoryBytes,
        processCount,
      });
    }

    this.previous = current;
    this.previousSampleAt = now;
    return result;
  }
}

async function readAllProcesses(): Promise<Map<number, ProcNode>> {
  const nodes = new Map<number, ProcNode>();
  let entries: string[];
  try {
    entries = await readdir('/proc');
  } catch {
    return nodes;
  }
  await Promise.all(
    entries
      .filter((entry) => /^\d+$/.test(entry))
      .map(async (entry) => {
        const pid = Number(entry);
        try {
          const raw = await readFile(`/proc/${pid}/stat`, 'utf8');
          const closeParen = raw.lastIndexOf(')');
          if (closeParen < 0) return;
          const rest = raw.slice(closeParen + 2).trim().split(/\s+/);
          const ppid = Number(rest[1]);
          const utime = Number(rest[11]);
          const stime = Number(rest[12]);
          const rssPages = Number(rest[21]);
          if (!Number.isFinite(ppid)) return;
          nodes.set(pid, {
            pid,
            ppid,
            cpuTicks: (Number.isFinite(utime) ? utime : 0) + (Number.isFinite(stime) ? stime : 0),
            rssBytes: (Number.isFinite(rssPages) ? Math.max(0, rssPages) : 0) * PAGE_SIZE,
          });
        } catch {
          // Processes vanish between readdir and read; ignore.
        }
      }),
  );
  return nodes;
}

const MIN_CPU_SAMPLE_MS = 1_500;
let previousCoreCpu = os.cpus().map((cpu) => ({ ...cpu.times }));
let previousCoreCpuAt = Date.now();
let cachedCoreUsage: { usagePercent: number; cores: number[] } = {
  usagePercent: 0,
  cores: previousCoreCpu.map(() => 0),
};

export function systemCpuPercent(): number {
  return systemCpuCoreUsage().usagePercent;
}

export function systemCpuCoreUsage(): { usagePercent: number; cores: number[] } {
  const now = Date.now();
  const sampleWindow = now - previousCoreCpuAt;
  if (sampleWindow < MIN_CPU_SAMPLE_MS) {
    return {
      usagePercent: cachedCoreUsage.usagePercent,
      cores: [...cachedCoreUsage.cores],
    };
  }

  const current = os.cpus().map((cpu) => ({ ...cpu.times }));
  previousCoreCpuAt = now;
  const cores: number[] = [];
  let totalIdle = 0;
  let totalAll = 0;

  for (let index = 0; index < current.length; index += 1) {
    const nowTimes = current[index];
    const before = previousCoreCpu[index];
    if (!nowTimes || !before) {
      cores.push(0);
      continue;
    }
    const nowTotal = nowTimes.user + nowTimes.nice + nowTimes.sys + nowTimes.irq + nowTimes.idle;
    const beforeTotal = before.user + before.nice + before.sys + before.irq + before.idle;
    const idleDelta = nowTimes.idle - before.idle;
    const totalDelta = nowTotal - beforeTotal;
    totalIdle += idleDelta;
    totalAll += totalDelta;
    cores.push(
      totalDelta > 0
        ? Math.min(100, Math.max(0, Math.round((1 - idleDelta / totalDelta) * 1000) / 10))
        : 0,
    );
  }

  previousCoreCpu = current;
  if (sampleWindow > 10_000) {
    cachedCoreUsage = { usagePercent: 0, cores: cores.map(() => 0) };
    return {
      usagePercent: cachedCoreUsage.usagePercent,
      cores: [...cachedCoreUsage.cores],
    };
  }
  const usagePercent =
    totalAll > 0
      ? Math.min(100, Math.max(0, Math.round((1 - totalIdle / totalAll) * 1000) / 10))
      : 0;
  cachedCoreUsage = { usagePercent, cores };
  return {
    usagePercent: cachedCoreUsage.usagePercent,
    cores: [...cachedCoreUsage.cores],
  };
}

function readMountUsage(
  mountpoint: string,
  fallbackBytes: number,
): Omit<
  DiskUsage,
  'device' | 'label' | 'model' | 'mountpoint' | 'filesystem' | 'mounted' | 'temperatureC'
> {
  try {
    const stats = statfsSync(mountpoint);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    return {
      totalBytes,
      usedBytes,
      freeBytes,
      usagePercent: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0,
    };
  } catch {
    return {
      totalBytes: fallbackBytes,
      usedBytes: 0,
      freeBytes: 0,
      usagePercent: 0,
    };
  }
}

function devicePath(name: string): string {
  return name.startsWith('/dev/') ? name : `/dev/${name}`;
}

function normalizeText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function readTemperatureFile(file: string): number | null {
  try {
    const value = Number(readFileSync(file, 'utf8').trim());
    return Number.isFinite(value) && value > 0 ? Math.round((value / 1000) * 10) / 10 : null;
  } catch {
    return null;
  }
}

function readHwmonDirectory(directory: string): number | null {
  try {
    const entries = readdirSync(directory);
    const values = entries
      .filter((entry) => /^temp\d+_input$/.test(entry))
      .map((entry) => readTemperatureFile(path.join(directory, entry)))
      .filter((value): value is number => value !== null);
    return values.length > 0 ? Math.max(...values) : null;
  } catch {
    return null;
  }
}

function readDiskTemperature(diskName: string): number | null {
  if (!diskName) return null;
  const controller = /^(nvme\d+)n\d+$/.exec(diskName)?.[1];
  const roots = [
    `/sys/class/block/${diskName}/device/hwmon`,
    `/sys/class/block/${diskName}/device/device/hwmon`,
    `/sys/class/block/${diskName}/device`,
    controller ? `/sys/class/nvme/${controller}/device/hwmon` : null,
    controller ? `/sys/class/block/${controller}/device/hwmon` : null,
  ].filter((entry): entry is string => Boolean(entry));

  for (const root of roots) {
    try {
      const entries = readdirSync(root);
      if (entries.some((entry) => /^temp\d+_input$/.test(entry))) {
        const direct = readHwmonDirectory(root);
        if (direct !== null) return direct;
      }
      for (const entry of entries.filter((name) => /^hwmon\d+$/.test(name))) {
        const value = readHwmonDirectory(path.join(root, entry));
        if (value !== null) return value;
      }
    } catch {
      // Try the next possible sysfs location.
    }
  }
  return null;
}

async function collectFromLsblkAsync(): Promise<DiskUsage[]> {
  const { stdout: raw } = await execFileAsync(
    'lsblk',
    ['-J', '-b', '-o', 'NAME,TYPE,SIZE,FSTYPE,LABEL,MOUNTPOINT,MODEL'],
    { encoding: 'utf8', timeout: 2_500, maxBuffer: 1024 * 1024 },
  );
  const parsed = JSON.parse(raw) as { blockdevices?: LsblkDevice[] };
  const roots = Array.isArray(parsed.blockdevices) ? parsed.blockdevices : [];
  const disks: DiskUsage[] = [];
  const seenMounts = new Set<string>();

  const walk = (device: LsblkDevice, disk: LsblkDevice, temperatureC: number | null) => {
    const mountpoint = normalizeText(device.mountpoint);
    if (mountpoint && !seenMounts.has(mountpoint)) {
      seenMounts.add(mountpoint);
      const model = normalizeText(disk.model) ?? normalizeText(device.model);
      const label = normalizeText(device.label) ?? model ?? normalizeText(device.name) ?? 'Disk';
      const usage = readMountUsage(mountpoint, Number(device.size ?? disk.size ?? 0));
      disks.push({
        device: devicePath(device.name ?? ''),
        label,
        model,
        mountpoint,
        filesystem: normalizeText(device.fstype),
        mounted: true,
        temperatureC,
        ...usage,
      });
    }
    for (const child of device.children ?? []) walk(child, disk, temperatureC);
  };

  for (const disk of roots) {
    const name = disk.name ?? '';
    if (disk.type !== 'disk' || /^(loop|zram|ram|sr|fd)/.test(name)) continue;
    const before = disks.length;
    const temperatureC = readDiskTemperature(name);
    walk(disk, disk, temperatureC);
    if (disks.length === before) {
      disks.push({
        device: devicePath(name),
        label: normalizeText(disk.label) ?? normalizeText(disk.model) ?? name,
        model: normalizeText(disk.model),
        mountpoint: null,
        filesystem: normalizeText(disk.fstype),
        totalBytes: Number(disk.size ?? 0),
        usedBytes: 0,
        freeBytes: 0,
        usagePercent: 0,
        mounted: false,
        temperatureC,
      });
    }
  }

  return disks.sort(sortDisks);
}

function decodeMountField(value: string): string {
  return value
    .replace(/\\040/g, ' ')
    .replace(/\\011/g, '\t')
    .replace(/\\012/g, '\n')
    .replace(/\\134/g, '\\');
}

function collectFromProcMounts(): DiskUsage[] {
  let raw: string;
  try {
    raw = readFileSync('/proc/mounts', 'utf8');
  } catch {
    return [];
  }

  const disks: DiskUsage[] = [];
  const seenMounts = new Set<string>();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const [rawDevice, rawMountpoint, rawFilesystem] = line.split(' ');
    if (!rawDevice || !rawMountpoint || !rawFilesystem) continue;
    const device = decodeMountField(rawDevice);
    const mountpoint = decodeMountField(rawMountpoint);
    const filesystem = decodeMountField(rawFilesystem);
    if (!device.startsWith('/dev/') || SKIPPED_FILESYSTEMS.has(filesystem)) continue;
    if (/^\/dev\/(loop|zram|ram|sr|fd)/.test(device) || seenMounts.has(mountpoint)) continue;
    seenMounts.add(mountpoint);
    const name = device.split('/').pop() ?? device;
    const usage = readMountUsage(mountpoint, 0);
    disks.push({
      device,
      label: name,
      model: null,
      mountpoint,
      filesystem,
      mounted: true,
      temperatureC: readDiskTemperature(name),
      ...usage,
    });
  }
  return disks.sort(sortDisks);
}

function sortDisks(a: DiskUsage, b: DiskUsage): number {
  if (a.mounted !== b.mounted) return a.mounted ? -1 : 1;
  return (a.mountpoint ?? a.device).localeCompare(b.mountpoint ?? b.device);
}

export async function refreshSystemDisks(): Promise<DiskUsage[]> {
  if (!isLinux) return [];
  if (Date.now() - diskCache.at < DISK_CACHE_MS) return diskCache.disks;
  if (diskRefreshPromise) return diskRefreshPromise;

  diskRefreshPromise = (async () => {
    let disks: DiskUsage[] = [];
    try {
      disks = await collectFromLsblkAsync();
    } catch {
      disks = [];
    }
    if (disks.length === 0) {
      try {
        disks = collectFromProcMounts();
      } catch {
        disks = [];
      }
    }
    diskCache = { at: Date.now(), disks };
    return disks;
  })().finally(() => {
    diskRefreshPromise = null;
  });

  return diskRefreshPromise;
}

export function systemDisks(): DiskUsage[] {
  if (!isLinux) return [];
  if (Date.now() - diskCache.at >= DISK_CACHE_MS) {
    if (diskCache.at === 0) {
      try {
        diskCache = { at: Date.now(), disks: collectFromProcMounts() };
      } catch {
        diskCache = { at: Date.now(), disks: [] };
      }
    }
    void refreshSystemDisks();
  }
  return diskCache.disks;
}

export function systemMetrics() {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  return {
    cpuUsagePercent: systemCpuPercent(),
    cpuCores: os.cpus().length,
    memoryUsedBytes: used,
    memoryTotalBytes: total,
    memoryPercent: total > 0 ? Math.round((used / total) * 1000) / 10 : 0,
    loadAverage: os.loadavg(),
    uptimeSeconds: os.uptime(),
    platform: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    nodeVersion: process.version,
    disks: systemDisks(),
  };
}
