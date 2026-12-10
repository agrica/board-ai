import { EventEmitter } from 'node:events';
import type { FSWatcher } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoadedSources, ResolvedFile, SystemSourceT } from './config';
import type { SystemReader } from './system';
import { freshStore } from '@/test/fresh-store';

type Runner = typeof import('./runner');

let ctx: Awaited<ReturnType<typeof freshStore>>;
let runner: Runner;
let root: string;
let logs: string[];
const started: { stop(): Promise<void> }[] = [];

beforeEach(async () => {
  ctx = await freshStore();
  runner = await import('./runner');
  root = path.join(path.dirname(ctx.dir), 'files');
  await mkdir(root);
  logs = [];
});

afterEach(async () => {
  vi.useRealTimers();
  for (const r of started.splice(0)) await r.stop();
  await runner.stopSources();
  await ctx.cleanup();
});

const log = (message: string) => logs.push(message);
let cpu = { idle: 0, total: 0 };
const system: SystemReader = {
  cpuTimes: () => cpu,
  memory: () => ({ total: 100, free: 40 }),
  uptime: () => 3600,
  loadavg: () => [0, 0, 0],
  platform: 'linux',
  disk: async () => ({ total: 100, free: 50, available: 50 }),
};

const denied = () => {
  throw Object.assign(new Error('denied'), { code: 'EPERM' });
};
const writeConfig = (data: unknown) => writeFile(path.join(root, 'sources.json'), JSON.stringify(data));

/** A watcher whose events the test fires by hand. */
class FakeWatcher extends EventEmitter {
  closed = false;
  close() {
    this.closed = true;
  }
  unref() {
    return this;
  }
}
const watchers = new Map<string, { watcher: FakeWatcher; listener: (event: string, name: string | null) => void }>();
const watch = (dir: string, listener: (event: string, name: string | Buffer | null) => void) => {
  const watcher = new FakeWatcher();
  watchers.set(dir, { watcher, listener });
  return watcher as unknown as FSWatcher;
};

function config(over: Partial<LoadedSources> = {}): LoadedSources {
  return { file: path.join(root, 'sources.json'), system: [], files: [], roots: [root], rejected: [], ...over };
}
const metric = (over: Partial<SystemSourceT> = {}): SystemSourceT => ({ board: 'm', card: 'cpu', metric: 'cpu', every: 5, ...over });
const fileSource = (name: string, over: Partial<ResolvedFile> = {}): ResolvedFile => ({
  board: 'f',
  card: 'out',
  file: name,
  parse: 'text',
  path: path.join(root, name),
  root,
  display: name,
  ...over,
});
function start(cfg: LoadedSources, deps: Partial<import('./runner').RunnerDeps> = {}) {
  const r = runner.createRunner(cfg, { system, log, watch, ...deps });
  started.push(r);
  return r;
}
const card = async (board: string, id: string) => (await ctx.store.getBoard(board))?.cards.find((c) => c.id === id);

describe('system sources', () => {
  it('feeds a kpi on its interval and trims the sparkline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await ctx.store.putCards('m', [{ id: 'cpu', title: 'CPU', content: { type: 'kpi', value: 0 } }]);
    cpu = { idle: 50, total: 100 };
    const r = start(config({ system: [metric({ keep: 2, warnAt: 60 })] }));
    await r.refresh();
    expect((await card('m', 'cpu'))?.content).toMatchObject({ value: 50, unit: '%', status: 'ok', sparkline: [50] });

    cpu = { idle: 60, total: 200 };
    await vi.advanceTimersByTimeAsync(5000);
    await r.refresh();
    cpu = { idle: 60, total: 300 };
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(async () => expect((await card('m', 'cpu'))?.content).toMatchObject({ value: 100, status: 'warning' }));
    const content = (await card('m', 'cpu'))?.content as { sparkline: number[] };
    expect(content.sparkline).toHaveLength(2);
    expect((await card('m', 'cpu'))?.tone).toBe('warning');
  });

  it('shows an error on the card once, then restores its own tone and subtitle', async () => {
    await ctx.store.putCards('m', [{ id: 'cpu', title: 'CPU', subtitle: 'Mine', tone: 'info', content: { type: 'markdown', markdown: 'x' } }]);
    const r = start(config({ system: [metric()] }));
    await r.refresh();
    let shown = await card('m', 'cpu');
    expect(shown).toMatchObject({ tone: 'error' });
    expect(shown?.subtitle).toMatch(/^Source en erreur : card "cpu" is a markdown card/);
    const version = (await ctx.store.getBoard('m'))?.version;
    await r.refresh();
    expect(logs.filter((l) => l.includes('markdown card'))).toHaveLength(1);
    expect((await ctx.store.getBoard('m'))?.version).toBe(version);

    await ctx.store.putCards('m', [{ id: 'cpu', title: 'CPU', subtitle: 'Source en erreur : old', tone: 'error', content: { type: 'kpi', value: 0 } }]);
    await r.refresh();
    shown = await card('m', 'cpu');
    expect(shown).toMatchObject({ subtitle: 'Mine', tone: 'info', content: { type: 'kpi', unit: '%' } });
    expect(logs).toContain('m/cpu: recovered');
  });

  it('logs a missing board or card without crashing', async () => {
    const r = start(config({ system: [metric({ board: 'nope' }), metric({ board: 'm', card: 'ghost', metric: 'memory' })] }));
    await ctx.store.putCards('m', [{ id: 'other', title: 'O', content: { type: 'kpi', value: 0 } }]);
    await r.refresh();
    expect(logs.toSorted()).toEqual(['m/ghost: card "ghost" is not on board "m"', 'nope/cpu: board "nope" does not exist']);
  });

  it('logs when even the error cannot be shown', async () => {
    await ctx.store.putCards('m', [{ id: 'cpu', title: 'CPU', content: { type: 'markdown', markdown: 'x' } }]);
    const patchCards = vi.fn<typeof ctx.store.patchCards>().mockRejectedValue(new Error('disk full'));
    await start(config({ system: [metric()] }), { patchCards }).refresh();
    expect(logs[1]).toBe('m/cpu: could not mark the card as failing: disk full');
  });

  it('lets several sources of one board write together without a conflict', async () => {
    // More sources than write tries: retrying alone would not save the last ones.
    const ids = Array.from({ length: runner.WRITE_TRIES + 3 }, (_, i) => `k${i}`);
    await ctx.store.putCards('m', ids.map((id) => ({ id, title: id, content: { type: 'kpi' as const, value: 0 } })));
    const r = start(config({ system: ids.map((id) => metric({ card: id, metric: 'memory' })) }));
    await r.refresh();
    expect(logs).toEqual([]);
    for (const id of ids) expect((await card('m', id))?.content).toMatchObject({ value: 60 });
  });

  it('keeps what an agent wrote on a failing card when the source recovers', async () => {
    await ctx.store.putCards('m', [{ id: 'cpu', title: 'CPU', subtitle: 'A', tone: 'success', content: { type: 'markdown', markdown: 'x' } }]);
    const r = start(config({ system: [metric()] }));
    await r.refresh();
    expect((await card('m', 'cpu'))?.tone).toBe('error');
    await ctx.store.putCards('m', [{ id: 'cpu', title: 'CPU', subtitle: 'B', content: { type: 'kpi', value: 0 } }]);
    await r.refresh();
    const shown = await card('m', 'cpu');
    expect(shown).toMatchObject({ subtitle: 'B', content: { type: 'kpi', unit: '%' } });
    expect(shown?.tone).not.toBe('success');
    expect(logs).toContain('m/cpu: recovered');
  });

  it('gives up after a bounded number of tries while the board keeps changing', async () => {
    await ctx.store.putCards('m', [{ id: 'g', title: 'G', content: { type: 'kpi', value: 0 } }]);
    let calls = 0;
    const patchCards: typeof ctx.store.patchCards = async (...args) => {
      calls++;
      if (args[2]?.expectedVersion !== undefined) await ctx.store.patchCards('m', [{ card: 'g', title: `T${calls}` }]);
      return ctx.store.patchCards(...args);
    };
    await start(config({ system: [metric({ card: 'g', metric: 'memory' })] }), { patchCards }).refresh();
    // WRITE_TRIES guarded writes, then the unguarded write that marks the card as failing.
    expect(calls).toBe(runner.WRITE_TRIES + 1);
    expect(logs[0]).toMatch(/^m\/g: Board "m" changed/);
  });

  it('retries once when the board changed between the read and the write', async () => {
    await ctx.store.putCards('m', [{ id: 'g', title: 'G', content: { type: 'gauge', items: [{ label: 'CPU', value: 0 }] } }]);
    let calls = 0;
    const patchCards: typeof ctx.store.patchCards = async (...args) => {
      if (calls++ === 0) await ctx.store.patchCards('m', [{ card: 'g', title: 'Renamed' }]);
      return ctx.store.patchCards(...args);
    };
    await start(config({ system: [metric({ card: 'g', metric: 'memory' })] }), { patchCards }).refresh();
    expect(await card('m', 'g')).toMatchObject({ title: 'Renamed', content: { items: [{ label: 'CPU', value: 60 }] } });
    expect(calls).toBe(2);
    expect(logs).toEqual([]);
  });
});

describe('file sources', () => {
  it('reads a file at start and again after a debounced change in its folder', async () => {
    await ctx.store.putCards('f', [{ id: 'out', title: 'Out', content: { type: 'markdown', markdown: '' } }]);
    await writeFile(path.join(root, 'notes.md'), '# One');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const r = start(config({ files: [fileSource('notes.md'), fileSource('other.md', { card: 'other' })] }));
    await r.refresh();
    expect((await card('f', 'out'))?.content).toEqual({ type: 'markdown', markdown: '# One' });
    expect(watchers.get(root)).toBeDefined();

    await writeFile(path.join(root, 'notes.md'), '# Two');
    const { listener } = watchers.get(root)!;
    listener('change', 'unrelated.txt');
    listener('change', 'notes.md');
    listener('rename', 'NOTES.md'.toLowerCase());
    await vi.advanceTimersByTimeAsync(runner.DEBOUNCE_MS);
    await vi.waitFor(async () => expect((await card('f', 'out'))?.content).toEqual({ type: 'markdown', markdown: '# Two' }));
    // An event without a file name may concern any file of the folder.
    listener('change', null);
    await vi.advanceTimersByTimeAsync(runner.DEBOUNCE_MS);
    await vi.waitFor(() => expect(logs.some((l) => l.startsWith('f/other:'))).toBe(true));
  });

  it('runs a source once more when it changes during a read', async () => {
    await ctx.store.putCards('f', [{ id: 'out', title: 'Out', content: { type: 'markdown', markdown: '' } }]);
    await writeFile(path.join(root, 'a.md'), 'a');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reads = 0;
    const getBoard = async (id: string) => {
      if (reads++ === 0) await gate;
      return ctx.store.getBoard(id);
    };
    const r = start(config({ files: [fileSource('a.md')] }), { getBoard });
    const first = r.refresh();
    const second = r.refresh();
    release();
    await Promise.all([first, second]);
    expect(reads).toBe(2);
  });

  it('watches a folder created later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await ctx.store.putCards('f', [{ id: 'out', title: 'Out', content: { type: 'markdown', markdown: '' } }]);
    const missing = path.join(root, 'build');
    let fail = true;
    const flaky = (dir: string, listener: (event: string, name: string | Buffer | null) => void) => {
      if (fail) throw Object.assign(new Error('no such folder'), { code: 'ENOENT' });
      return watch(dir, listener);
    };
    const r = start(config({ files: [fileSource('build/report.md')] }), { watch: flaky });
    await r.refresh();
    expect((await card('f', 'out'))?.subtitle).toBe('Source en erreur : file not found: build/report.md');
    await mkdir(missing);
    await writeFile(path.join(missing, 'report.md'), 'ok');
    fail = false;
    await vi.advanceTimersByTimeAsync(runner.RETRY_MS);
    await vi.waitFor(async () => expect((await card('f', 'out'))?.content).toEqual({ type: 'markdown', markdown: 'ok' }));
    expect((await card('f', 'out'))?.subtitle).toBeUndefined();
  });

  it('logs a folder it cannot watch, and watches again after a watcher error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    start(config({ files: [fileSource('x.md')] }), { watch: denied });
    expect(logs).toEqual(["cannot watch x.md's folder: denied"]);

    logs = [];
    start(config({ files: [fileSource('y.md')] }));
    const first = watchers.get(root)!;
    first.watcher.emit('error', new Error('gone'));
    expect(first.watcher.closed).toBe(true);
    expect(logs).toEqual(["stopped watching y.md's folder: gone"]);
    await vi.advanceTimersByTimeAsync(runner.RETRY_MS);
    expect(watchers.get(root)).not.toBe(first);
  });

  it('watches a real folder with fs.watch', async () => {
    await ctx.store.putCards('f', [{ id: 'out', title: 'Out', content: { type: 'kpi', value: 0 } }]);
    await writeFile(path.join(root, 'value.json'), JSON.stringify({ n: 1 }));
    const r = runner.createRunner(config({ files: [fileSource('value.json', { parse: 'json', select: 'n' })] }), { log });
    started.push(r);
    await r.refresh();
    expect((await card('f', 'out'))?.content).toMatchObject({ value: 1 });
    await writeFile(path.join(root, 'value.json'), JSON.stringify({ n: 2 }));
    await vi.waitFor(async () => expect((await card('f', 'out'))?.content).toMatchObject({ value: 2 }), { timeout: 5000 });
  });

  it('stops: no timer, watcher or run survives', async () => {
    const r = start(config({ system: [metric()], files: [fileSource('z.md')] }));
    await r.stop();
    expect(watchers.get(root)?.watcher.closed).toBe(true);
    await r.refresh();
    expect(logs).toEqual([]);
  });
});

describe('startSources', () => {

  it('stays off without a config file and refuses an invalid one', async () => {
    expect(await runner.startSources({ file: path.join(root, 'none.json'), deps: { log } })).toBeNull();
    await writeFile(path.join(root, 'sources.json'), '{');
    expect(await runner.startSources({ file: path.join(root, 'sources.json'), deps: { log } })).toBeNull();
    expect(logs[0]).toMatch(/^not started: sources\.json is not valid JSON/);
  });

  it('starts from BOARD_SOURCES and reports ignored entries', async () => {
    await ctx.store.putCards('m', [{ id: 'mem', title: 'M', content: { type: 'kpi', value: 0 } }]);
    vi.stubEnv('BOARD_SOURCES', path.join(path.dirname(ctx.dir), 'sources.json'));
    await writeFile(path.join(path.dirname(ctx.dir), 'sources.json'), JSON.stringify({ system: [{ board: 'm', card: 'mem', metric: 'memory', every: 60 }], files: [{ board: 'm', card: 'x', file: '/etc/passwd', parse: 'text' }] }));
    const r = await runner.startSources({ deps: { log, system, watch } });
    expect(r).not.toBeNull();
    started.push(r!);
    expect(logs[0]).toContain('ignored files.0 (m/x)');
    expect(logs[1]).toBe('started: 1 system, 0 file and 0 HTTP source(s) from sources.json');
    await vi.waitFor(async () => expect((await card('m', 'mem'))?.content).toMatchObject({ value: 60 }));
  });

  it('starts once per process and can be stopped', async () => {
    await writeConfig({});
    const file = path.join(root, 'sources.json');
    const a = runner.ensureSourcesStarted({ file, deps: { log } });
    const b = runner.ensureSourcesStarted({ file, deps: { log } });
    expect(a).toBe(b);
    expect(await a).not.toBeNull();
    await runner.stopSources();
    const c = runner.ensureSourcesStarted({ file: path.join(root, 'none.json') });
    expect(c).not.toBe(a);
    expect(await c).toBeNull();
  });
});

describe('instrumentation', () => {
  it('starts the sources in the Node.js runtime only', async () => {
    vi.stubEnv('BOARD_SOURCES', path.join(root, 'none.json'));
    const { register } = await import('@/instrumentation');
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    await register();
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    await register();
    expect(await runner.ensureSourcesStarted()).toBeNull();
  });

  it('never lets a sources failure stop the server', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.doMock('./runner', () => ({ ensureSourcesStarted: () => Promise.reject(new Error('boom')) }));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.resetModules();
    const { register } = await import('@/instrumentation');
    await register();
    expect(error).toHaveBeenCalledWith('[board] sources: not started:', expect.any(Error));
    vi.doUnmock('./runner');
  });
});
