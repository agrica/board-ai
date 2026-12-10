import { describe, expect, it, vi } from 'vitest';
import type { SystemSourceT } from './config';
import { createMetricReader, formatUptime, gib, nodeSystem, SourceError, thresholdStatus, worst, type SystemReader } from './system';

const source = (over: Partial<SystemSourceT>): SystemSourceT => ({ board: 'b', card: 'c', metric: 'cpu', every: 5, ...over });

function fakeSystem(over: Partial<SystemReader> = {}): SystemReader {
  return {
    cpuTimes: () => ({ idle: 0, total: 0 }),
    memory: () => ({ total: 16 * 1024 ** 3, free: 4 * 1024 ** 3 }),
    uptime: () => 3 * 86_400 + 4 * 3600,
    loadavg: () => [1.234, 0.5, 0.25],
    platform: 'linux',
    disk: async () => ({ total: 100, free: 30, available: 20 }),
    ...over,
  };
}

describe('thresholds', () => {
  it('maps a value to ok, warning or error only when thresholds are set', () => {
    expect(thresholdStatus(50, {})).toBeUndefined();
    expect(thresholdStatus(50, { warnAt: 70 })).toBe('ok');
    expect(thresholdStatus(70, { warnAt: 70, errorAt: 90 })).toBe('warning');
    expect(thresholdStatus(95, { warnAt: 70, errorAt: 90 })).toBe('error');
    expect(thresholdStatus(95, { errorAt: 90 })).toBe('error');
  });

  it('keeps the worst status', () => {
    expect(worst([undefined, 'ok', 'warning', 'ok'])).toBe('warning');
    expect(worst(['error', 'warning'])).toBe('error');
    expect(worst([undefined])).toBeUndefined();
  });
});

describe('metric readers', () => {
  it('computes CPU usage from the difference between two samples', async () => {
    const samples = [
      { idle: 800, total: 1000 },
      { idle: 850, total: 1100 },
      { idle: 850, total: 1100 },
    ];
    const read = createMetricReader(source({ metric: 'cpu', warnAt: 40 }), fakeSystem({ cpuTimes: () => samples.shift()! }));
    // First reading: the average since boot.
    expect(await read()).toMatchObject({ value: 20, numeric: 20, unit: '%', status: 'ok' });
    expect(await read()).toMatchObject({ value: 50, status: 'warning' });
    // No time elapsed: no division by zero.
    expect((await read()).value).toBe(0);
  });

  it('reads memory, uptime and load', async () => {
    const system = fakeSystem();
    expect(await createMetricReader(source({ metric: 'memory', errorAt: 70 }), system)()).toMatchObject({ value: 75, status: 'error', caption: `${gib(12 * 1024 ** 3)} utilisés sur ${gib(16 * 1024 ** 3)}` });
    const uptime = await createMetricReader(source({ metric: 'uptime' }), system)();
    expect(uptime).toMatchObject({ value: '3 j 4 h' });
    expect(uptime.numeric).toBeUndefined();
    expect(await createMetricReader(source({ metric: 'load' }), system)()).toMatchObject({ value: 1.23, numeric: 1.23 });
  });

  it('refuses the load average on Windows rather than showing zeros', async () => {
    await expect(createMetricReader(source({ metric: 'load' }), fakeSystem({ platform: 'win32' }))()).rejects.toThrow(SourceError);
  });

  it('reports disks like df, with the fullest one as the value', async () => {
    const disks: Record<string, { total: number; free: number; available: number }> = {
      '/': { total: 100, free: 30, available: 20 },
      '/data': { total: 200, free: 190, available: 190 },
    };
    const read = createMetricReader(source({ metric: 'disks', paths: ['/', '/data'], warnAt: 50, errorAt: 90 }), fakeSystem({ disk: async (p) => disks[p]! }));
    const reading = await read();
    // 70 used out of 70 + 20 usable.
    expect(reading).toMatchObject({ value: 77.8, status: 'warning' });
    expect(reading.disks?.map((d) => [d.path, d.usedPct, d.status])).toEqual([
      ['/', 77.8, 'warning'],
      ['/data', 5, 'ok'],
    ]);
    expect(reading.caption).toContain('Le plus plein : /');

    const single = await createMetricReader(source({ metric: 'disks' }), fakeSystem())();
    expect(single.caption).toContain('libres sur');
  });

  it('names the disk it cannot read', async () => {
    const read = createMetricReader(source({ metric: 'disks', paths: ['Z:\\'] }), fakeSystem({ disk: async () => Promise.reject(Object.assign(new Error('x'), { code: 'ENOENT' })) }));
    await expect(read()).rejects.toThrow('cannot read disk "Z:\\": ENOENT');
    const empty = createMetricReader(source({ metric: 'disks', paths: ['/'] }), fakeSystem({ disk: async () => ({ total: 0, free: 0, available: 0 }) }));
    expect((await empty()).value).toBe(0);
  });

  it('formats uptime for short and long durations', () => {
    expect(formatUptime(59)).toBe('0 min');
    expect(formatUptime(3 * 3600 + 120)).toBe('3 h 2 min');
    expect(formatUptime(2 * 86_400)).toBe('2 j 0 h');
  });

  it('reads the real machine without a shell', async () => {
    const times = nodeSystem.cpuTimes();
    expect(times.total).toBeGreaterThanOrEqual(times.idle);
    expect(nodeSystem.memory().total).toBeGreaterThan(0);
    expect(nodeSystem.uptime()).toBeGreaterThan(0);
    expect(nodeSystem.loadavg()).toHaveLength(3);
    const disk = await nodeSystem.disk(process.cwd());
    expect(disk.total).toBeGreaterThan(0);
    const spy = vi.spyOn(nodeSystem, 'cpuTimes');
    await createMetricReader(source({ metric: 'cpu' }))();
    expect(spy).toHaveBeenCalled();
  });
});
