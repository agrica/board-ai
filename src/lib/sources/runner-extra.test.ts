import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoadedSources, ResolvedHttp } from './config';
import type { FileReading } from './files';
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
  await ctx.cleanup();
});

const log = (message: string) => logs.push(message);
const config = (over: Partial<LoadedSources> = {}): LoadedSources => ({ file: path.join(root, 'sources.json'), system: [], files: [], roots: [], rejected: [], ...over });
const http = (over: Partial<ResolvedHttp> = {}): ResolvedHttp => ({ board: 'h', card: 'temp', url: 'http://nas/t', every: 15, parse: 'json', hosts: [{ host: 'nas' }], display: 'http://nas/t', ...over });
function start(cfg: LoadedSources, deps: Partial<import('./runner').RunnerDeps> = {}) {
  const r = runner.createRunner(cfg, { log, watch: () => ({ on() {}, unref() {}, close() {} }) as never, ...deps });
  started.push(r);
  return r;
}
const card = async (board: string, id: string) => (await ctx.store.getBoard(board))?.cards.find((c) => c.id === id);

describe('http sources', () => {
  it('reads on refresh and on every tick, and shows failures on the card', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await ctx.store.putCards('h', [{ id: 'temp', title: 'Température', content: { type: 'kpi', value: 0 } }]);
    let value = 20;
    let fail = false;
    const readHttp = vi.fn<() => Promise<FileReading>>(async () => {
      if (fail) throw new Error('http://nas/t: HTTP 500');
      return { kind: 'json', value: value++ };
    });
    const r = start(config({ http: [http()] }), { readHttp });
    await r.refresh();
    expect((await card('h', 'temp'))?.content).toMatchObject({ value: 20 });
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(async () => expect((await card('h', 'temp'))?.content).toMatchObject({ value: 21 }));
    fail = true;
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(async () => expect((await card('h', 'temp'))?.subtitle).toBe('Source en erreur : http://nas/t: HTTP 500'));
    expect(logs).toEqual(['h/temp: http://nas/t: HTTP 500']);
  });
});

describe('scheduled backup', () => {
  it('backs up when due, rotates, and schedules the next one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await ctx.store.putCards('main', [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }]);
    const dir = path.join(root, 'backups');
    let now = new Date('2026-12-10T00:00:00Z');
    start(config({ backup: { dir, every: 3600, keep: 2, history: true } }), { now: () => now, dataDir: ctx.dir, historyDb: ctx.historyDb });
    // The log line comes after the rename and the rotation: once it is there, the backup is complete.
    await vi.waitFor(() => expect(logs).toEqual(['backup written: board-backup-20261210-000000Z']));
    expect(await readdir(dir)).toEqual(['board-backup-20261210-000000Z']);
    const manifest = JSON.parse(await readFile(path.join(dir, 'board-backup-20261210-000000Z', 'manifest.json'), 'utf8'));
    expect(manifest.boards).toMatchObject([{ id: 'main', version: 1 }]);
    for (const hour of [1, 2]) {
      now = new Date(`2026-12-10T0${hour}:00:00Z`);
      await vi.advanceTimersByTimeAsync(3600_000);
      await vi.waitFor(() => expect(logs).toHaveLength(hour + 1));
    }
    expect(logs[2]).toBe('backup written: board-backup-20261210-020000Z (1 old one(s) removed)');
    expect((await readdir(dir)).toSorted()).toEqual(['board-backup-20261210-010000Z', 'board-backup-20261210-020000Z']);
  });

  it('waits for the newest backup to age, and logs a failure without stopping', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const dir = path.join(root, 'backups');
    await mkdir(path.join(dir, 'board-backup-20261210-000000Z'), { recursive: true });
    const createBackup = vi.fn<typeof import('./backup').createBackup>(async () => {
      throw new Error('disk full');
    });
    const now = new Date('2026-12-10T00:30:00Z');
    start(config({ backup: { dir, every: 3600, keep: 2, history: false } }), { now: () => now, createBackup });
    // The delay is computed from the folder (real I/O) before the timer exists.
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(createBackup).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(logs).toEqual(['backup failed: disk full']));
  });

  it('logs a backup folder it cannot read', async () => {
    const file = path.join(root, 'flat');
    await writeFile(file, 'x');
    start(config({ backup: { dir: file, every: 3600, keep: 1, history: false } }));
    await vi.waitFor(() => expect(logs[0]).toMatch(/^backup folder unreadable: ENOTDIR/));
  });
});
