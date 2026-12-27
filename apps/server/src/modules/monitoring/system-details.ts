import { readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CpuDetails,
  MemoryDetails,
  SystemDetails,
  SystemHardware,
  TemperatureReading,
} from '@server-manager/shared';
import { refreshSystemDisks, systemCpuCoreUsage } from '../../lib/process-metrics.js';

const CPU_SENSOR_CHIPS = /coretemp|k10temp|zenpower|cpu_thermal|x86_pkg_temp|soc_thermal|acpitz/i;
const MEMORY_SENSOR_CHIPS = /spd5118|jc42|dimm|ram|ee1004/i;

interface RawTemperature extends TemperatureReading {
  input: number;
}

function readText(file: string): string | null {
  try {
    const value = readFileSync(file, 'utf8').trim();
    return value || null;
  } catch {
    return null;
  }
}

function readDmiValue(name: string): string | null {
  return readText(`/sys/devices/virtual/dmi/id/${name}`);
}

function readOsName(): string {
  const raw = readText('/etc/os-release');
  if (raw) {
    const line = raw
      .split('\n')
      .find((entry) => entry.startsWith('PRETTY_NAME='));
    if (line) {
      return line
        .slice('PRETTY_NAME='.length)
        .replace(/^"|"$/g, '')
        .trim();
    }
  }
  return `${os.type()} ${os.release()}`;
}

function readHwmonTemperatures(): RawTemperature[] {
  let entries: string[];
  try {
    entries = readdirSync('/sys/class/hwmon');
  } catch {
    return [];
  }

  const sensors: RawTemperature[] = [];
  for (const entry of entries) {
    const directory = path.join('/sys/class/hwmon', entry);
    const chip = readText(path.join(directory, 'name')) ?? entry;
    let files: string[];
    try {
      files = readdirSync(directory);
    } catch {
      continue;
    }
    for (const file of files.filter((value) => /^temp\d+_input$/.test(value))) {
      const raw = Number(readText(path.join(directory, file)));
      if (!Number.isFinite(raw) || raw <= 0 || raw > 200_000) continue;
      const index = file.replace(/^temp/, '').replace(/_input$/, '');
      const label =
        readText(path.join(directory, `temp${index}_label`)) ?? `${chip} temp${index}`;
      sensors.push({
        chip,
        label,
        celsius: Math.round((raw / 1000) * 10) / 10,
        input: raw,
      });
    }
  }
  return sensors;
}

function readThermalZoneTemperatures(): RawTemperature[] {
  let entries: string[];
  try {
    entries = readdirSync('/sys/class/thermal').filter((entry) =>
      /^thermal_zone\d+$/.test(entry),
    );
  } catch {
    return [];
  }
  const sensors: RawTemperature[] = [];
  for (const entry of entries) {
    const directory = path.join('/sys/class/thermal', entry);
    const type = readText(path.join(directory, 'type')) ?? entry;
    if (!/cpu|pkg|acpitz|soc/i.test(type)) continue;
    const raw = Number(readText(path.join(directory, 'temp')));
    if (!Number.isFinite(raw) || raw <= 0) continue;
    sensors.push({
      chip: type,
      label: type,
      celsius: Math.round((raw / 1000) * 10) / 10,
      input: raw,
    });
  }
  return sensors;
}

function cpuTemperatures(): TemperatureReading[] {
  const sensors = readHwmonTemperatures();
  const cpu = sensors.filter(
    (sensor) =>
      CPU_SENSOR_CHIPS.test(sensor.chip) &&
      !MEMORY_SENSOR_CHIPS.test(sensor.chip) &&
      !/dimm|\bram\b/i.test(sensor.label),
  );
  if (cpu.length > 0) {
    return cpu.map(({ chip, label, celsius }) => ({ chip, label, celsius }));
  }
  return readThermalZoneTemperatures().map(({ chip, label, celsius }) => ({
    chip,
    label,
    celsius,
  }));
}

function memoryTemperatures(): TemperatureReading[] {
  return readHwmonTemperatures()
    .filter(
      (sensor) =>
        MEMORY_SENSOR_CHIPS.test(sensor.chip) || /\b(dimm|ram)\b/i.test(sensor.label),
    )
    .map(({ chip, label, celsius }) => ({ chip, label, celsius }));
}

function readCpu(): CpuDetails {
  const cpuInfo = os.cpus();
  const first = cpuInfo[0];
  const usage = systemCpuCoreUsage();
  return {
    model: first?.model?.trim() || 'Unknown CPU',
    speedMhz: first?.speed ?? 0,
    usagePercent: usage.usagePercent,
    cores: usage.cores.map((usagePercent, index) => ({ index, usagePercent })),
    temperatures: cpuTemperatures(),
  };
}

function readMemory(): MemoryDetails {
  const info = new Map<string, number>();
  try {
    for (const line of readFileSync('/proc/meminfo', 'utf8').split('\n')) {
      const match = /^(\w+):\s+(\d+)(?:\s+kB)?/.exec(line);
      if (match?.[1] && match[2]) info.set(match[1], Number(match[2]) * 1024);
    }
  } catch {
    // Fall back to os memory values below.
  }

  const totalBytes = info.get('MemTotal') ?? os.totalmem();
  const freeBytes = info.get('MemFree') ?? os.freemem();
  const buffersBytes = info.get('Buffers') ?? 0;
  const cachedBytes = (info.get('Cached') ?? 0) + (info.get('SReclaimable') ?? 0);
  const availableBytes = info.get('MemAvailable') ?? freeBytes + buffersBytes + cachedBytes;
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const swapTotalBytes = info.get('SwapTotal') ?? 0;
  const swapFreeBytes = info.get('SwapFree') ?? 0;

  return {
    totalBytes,
    usedBytes,
    availableBytes,
    freeBytes,
    cachedBytes,
    buffersBytes,
    swapTotalBytes,
    swapUsedBytes: Math.max(0, swapTotalBytes - swapFreeBytes),
    usagePercent:
      totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0,
    temperatures: memoryTemperatures(),
  };
}

let cachedHardware: SystemHardware | null = null;

function readHardware(): SystemHardware {
  if (cachedHardware) return cachedHardware;
  cachedHardware = {
    hostname: os.hostname(),
    os: readOsName(),
    kernel: os.release(),
    arch: os.arch(),
    nodeVersion: process.version,
    systemVendor: readDmiValue('sys_vendor'),
    systemModel: readDmiValue('product_name'),
    boardVendor: readDmiValue('board_vendor'),
    boardModel: readDmiValue('board_name'),
    biosVendor: readDmiValue('bios_vendor'),
    biosVersion: readDmiValue('bios_version'),
    biosDate: readDmiValue('bios_date'),
  };
  return cachedHardware;
}

export async function getSystemDetails(): Promise<SystemDetails> {
  const disks = await refreshSystemDisks();
  return {
    sampledAt: new Date().toISOString(),
    localTime: new Date().toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    uptimeSeconds: os.uptime(),
    loadAverage: os.loadavg(),
    cpu: readCpu(),
    memory: readMemory(),
    disks,
    hardware: readHardware(),
  };
}
