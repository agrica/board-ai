import { statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { StatusT } from '@/lib/board/schema';
import type { SystemSourceT } from './config';

/**
 * System metrics read in-process from node:os and fs.statfs: no shell and no child process, so
 * a sources.json entry can only choose among these fixed readings.
 */

export class SourceError extends Error {}

export interface DiskRow {
  path: string;
  total: number;
  free: number;
  usedPct: number;
  status?: StatusT;
}

export interface MetricReading {
  label: string;
  value: number | string;
  /** Numeric form of the value, for sparklines, gauges and thresholds (absent for uptime). */
  numeric?: number;
  unit?: string;
  caption?: string;
  status?: StatusT;
  disks?: DiskRow[];
}

export interface CpuTimes {
  idle: number;
  total: number;
}

/** What the runner needs from the machine; injected in tests for deterministic readings. */
export interface SystemReader {
  cpuTimes(): CpuTimes;
  memory(): { total: number; free: number };
  uptime(): number;
  loadavg(): number[];
  platform: NodeJS.Platform;
  disk(path: string): Promise<{ total: number; free: number; available: number }>;
}

export const nodeSystem: SystemReader = {
  cpuTimes() {
    let idle = 0;
    let total = 0;
    for (const { times } of os.cpus()) {
      idle += times.idle;
      total += times.user + times.nice + times.sys + times.idle + times.irq;
    }
    return { idle, total };
  },
  memory: () => ({ total: os.totalmem(), free: os.freemem() }),
  uptime: () => os.uptime(),
  loadavg: () => os.loadavg(),
  platform: process.platform,
  async disk(p) {
    const s = await statfs(/*turbopackIgnore: true*/ p);
    return { total: s.blocks * s.bsize, free: s.bfree * s.bsize, available: s.bavail * s.bsize };
  },
};

const fr = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;
const GIB = 1024 ** 3;
export const gib = (bytes: number) => `${fr.format(bytes / GIB)} Gio`;

export function thresholdStatus(value: number, { warnAt, errorAt }: Pick<SystemSourceT, 'warnAt' | 'errorAt'>): StatusT | undefined {
  if (errorAt !== undefined && value >= errorAt) return 'error';
  if (warnAt !== undefined && value >= warnAt) return 'warning';
  return warnAt === undefined && errorAt === undefined ? undefined : 'ok';
}

const RANK: Record<StatusT, number> = { unknown: 0, info: 0, ok: 1, warning: 2, error: 3 };
export const worst = (statuses: (StatusT | undefined)[]) =>
  statuses.reduce<StatusT | undefined>((acc, s) => (s && (!acc || RANK[s] > RANK[acc]) ? s : acc), undefined);

export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days} j ${hours} h`;
  if (hours) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

/** Keeps the previous CPU sample, since usage is a difference between two readings. */
export function createMetricReader(source: SystemSourceT, system: SystemReader = nodeSystem) {
  // Zero times on the first reading give the average since boot: a sensible first value.
  let previous: CpuTimes = { idle: 0, total: 0 };
  return async function read(): Promise<MetricReading> {
    switch (source.metric) {
      case 'cpu': {
        const current = system.cpuTimes();
        const total = current.total - previous.total;
        const idle = current.idle - previous.idle;
        previous = current;
        const pct = total > 0 ? round(Math.min(100, Math.max(0, (1 - idle / total) * 100))) : 0;
        return { label: 'Processeur', value: pct, numeric: pct, unit: '%', status: thresholdStatus(pct, source) };
      }
      case 'memory': {
        const { total, free } = system.memory();
        const used = total - free;
        const pct = total > 0 ? round((used / total) * 100) : 0;
        return { label: 'Mémoire', value: pct, numeric: pct, unit: '%', caption: `${gib(used)} utilisés sur ${gib(total)}`, status: thresholdStatus(pct, source) };
      }
      case 'uptime': {
        const seconds = system.uptime();
        return { label: 'Démarré depuis', value: formatUptime(seconds), caption: `Depuis le ${new Date(Date.now() - seconds * 1000).toLocaleString('fr-FR')}` };
      }
      case 'load': {
        // Windows has no load average: os.loadavg() returns zeros, which would read as an idle machine.
        if (system.platform === 'win32') throw new SourceError('the load average is not available on Windows; use the "cpu" metric');
        const [one = 0, five = 0, fifteen = 0] = system.loadavg();
        const value = round(one, 2);
        return { label: 'Charge', value, numeric: value, caption: `5 min : ${fr.format(five)} · 15 min : ${fr.format(fifteen)}`, status: thresholdStatus(value, source) };
      }
      case 'disks': {
        const paths = source.paths ?? [path.parse(/*turbopackIgnore: true*/ process.cwd()).root];
        const disks = await Promise.all(
          paths.map(async (p): Promise<DiskRow> => {
            let s: Awaited<ReturnType<SystemReader['disk']>>;
            try {
              s = await system.disk(p);
            } catch (error) {
              throw new SourceError(`cannot read disk "${p}": ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
            }
            // Like df: the share of the space usable by this process that is taken.
            const used = s.total - s.free;
            const usable = used + s.available;
            const usedPct = usable > 0 ? round((used / usable) * 100) : 0;
            return { path: p, total: s.total, free: s.available, usedPct, status: thresholdStatus(usedPct, source) };
          }),
        );
        const fullest = disks.reduce((a, b) => (b.usedPct > a.usedPct ? b : a));
        return {
          label: 'Disques',
          value: fullest.usedPct,
          numeric: fullest.usedPct,
          unit: '%',
          caption: disks.length > 1 ? `Le plus plein : ${fullest.path} (${gib(fullest.free)} libres)` : `${gib(fullest.free)} libres sur ${gib(fullest.total)}`,
          status: worst(disks.map((d) => d.status)),
          disks,
        };
      }
    }
  };
}
