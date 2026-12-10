import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshStore } from '@/test/fresh-store';
import type { BoardT } from './schema';

let ctx: Awaited<ReturnType<typeof freshStore>>;
let history: typeof import('./history');
beforeEach(async () => {
  ctx = await freshStore();
  history = await import('./history');
});
afterEach(async () => {
  await ctx.cleanup();
});

const board = (version: number, title = 'Main'): BoardT => ({
  id: 'main',
  title,
  columns: 12,
  sections: [],
  cards: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  version,
});

describe('history', () => {
  it('defaults to ./data/history.sqlite from the working directory, whatever BOARD_DATA_DIR says', () => {
    const cwd = path.resolve('x');
    expect(history.historyFile({ BOARD_DATA_DIR: path.resolve('tmp', 'boards') }, cwd)).toBe(path.join(cwd, 'data', 'history.sqlite'));
    expect(history.historyFile({ BOARD_HISTORY_DB: '' }, cwd)).toBe(path.join(cwd, 'data', 'history.sqlite'));
    expect(history.historyFile({ BOARD_HISTORY_DB: path.join(cwd, 'h.sqlite') }, '/ignored')).toBe(path.join(cwd, 'h.sqlite'));
    vi.stubEnv('BOARD_HISTORY_DB', undefined);
    expect(history.historyFile()).toBe(path.resolve('data', 'history.sqlite'));
  });

  it('keeps only the last HISTORY_LIMIT versions of each board', () => {
    for (let v = 1; v <= history.HISTORY_LIMIT + 5; v++) history.recordVersion(board(v), 'write');
    history.recordVersion({ ...board(1), id: 'other' }, 'delete');
    const versions = history.listVersions('main');
    expect(versions).toHaveLength(history.HISTORY_LIMIT);
    expect(versions[0]?.version).toBe(history.HISTORY_LIMIT + 5);
    expect(versions.at(-1)?.version).toBe(6);
    expect(history.listVersions('other')).toEqual([expect.objectContaining({ version: 1, reason: 'delete', cardCount: 0 })]);
    expect(history.latestVersion('main')).toBe(history.HISTORY_LIMIT + 5);
  });

  it('reads a saved version back and reports unknown ones', () => {
    history.recordVersion(board(3, 'Three'), 'write');
    expect(JSON.parse(history.readVersion('main', 3)!)).toMatchObject({ title: 'Three', version: 3 });
    expect(history.readVersion('main', 4)).toBeNull();
    expect(history.latestVersion('nothing')).toBe(0);
  });

  it('lists at most limit versions and purges one board only', () => {
    for (let v = 1; v <= 3; v++) history.recordVersion(board(v), 'write');
    history.recordVersion({ ...board(1), id: 'other' }, 'write');
    expect(history.listVersions('main', 2).map((e) => e.version)).toEqual([3, 2]);
    expect(history.purgeVersions('main')).toBe(3);
    expect(history.listVersions('main')).toEqual([]);
    expect(history.listVersions('other')).toHaveLength(1);
  });

  it('reopens on another file when BOARD_HISTORY_DB changes, and closes cleanly', () => {
    history.recordVersion(board(1), 'write');
    vi.stubEnv('BOARD_HISTORY_DB', path.join(path.dirname(ctx.dir), 'other.sqlite'));
    expect(history.listVersions('main')).toEqual([]);
    history.closeHistory();
    history.closeHistory(); // closing twice is harmless
  });
});

// Random text barely compresses, so the byte cap is reached with few versions.
const big = (version: number, size = 2000): BoardT => ({ ...board(version), subtitle: randomBytes(size).toString('base64') });

describe('history storage', () => {
  it('stores versions compressed and reports their sizes', () => {
    const repetitive = { ...board(1), subtitle: 'x'.repeat(20_000) };
    history.recordVersion(repetitive, 'write', 'claude');
    const [entry] = history.listVersions('main');
    expect(entry).toMatchObject({ version: 1, author: 'claude' });
    expect(entry!.rawBytes).toBe(JSON.stringify(repetitive).length);
    expect(entry!.bytes).toBeLessThan(entry!.rawBytes / 20);
    expect(JSON.parse(history.readVersion('main', 1)!)).toEqual(repetitive);
    history.recordVersion(board(2), 'write');
    expect(history.listVersions('main')[0]).not.toHaveProperty('author');
    expect(history.historyStats()).toMatchObject({ versions: 2, maxBytes: history.DEFAULT_MAX_MB * 1024 * 1024 });
  });

  it('migrates a database of the first layout, keeping every row readable', async () => {
    history.closeHistory();
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(ctx.historyDb);
    db.exec(`CREATE TABLE board_history (board TEXT NOT NULL, version INTEGER NOT NULL, saved_at TEXT NOT NULL, reason TEXT NOT NULL,
      title TEXT NOT NULL, card_count INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (board, version)) WITHOUT ROWID`);
    const insert = db.prepare('INSERT INTO board_history VALUES (?, ?, ?, ?, ?, ?, ?)');
    insert.run('main', 1, '2026-01-01T00:00:00.000Z', 'write', 'Main', 0, JSON.stringify(board(1, 'Old')));
    // Not text: SQLite lets a TEXT column hold a blob; it is carried over as it is.
    insert.run('main', 2, new Date().toISOString(), 'delete', 'Main', 0, Buffer.from(JSON.stringify(board(2, 'Blob'))));
    db.close();

    expect(history.listVersions('main')).toEqual([
      expect.objectContaining({ version: 2, reason: 'delete' }),
      expect.objectContaining({ version: 1, reason: 'write', savedAt: '2026-01-01T00:00:00.000Z' }),
    ]);
    expect(JSON.parse(history.readVersion('main', 1)!)).toMatchObject({ title: 'Old' });
    expect(JSON.parse(history.readVersion('main', 2)!)).toMatchObject({ title: 'Blob' });
    history.recordVersion(board(3), 'write');
    expect(history.latestVersion('main')).toBe(3);

    history.closeHistory();
    const check = new DatabaseSync(ctx.historyDb);
    try {
      expect(check.prepare('PRAGMA auto_vacuum').get()).toEqual({ auto_vacuum: 2 });
      expect(check.prepare('SELECT codec FROM board_history ORDER BY version').all().map((r) => r.codec)).toEqual(['br', 'text', 'br']);
    } finally {
      check.close();
    }
  });

  it('keeps the whole history under BOARD_HISTORY_MAX_MB, oldest versions first', () => {
    vi.stubEnv('BOARD_HISTORY_MAX_MB', '0.01'); // about 10 KB
    history.closeHistory();
    for (let v = 1; v <= 20; v++) history.recordVersion(big(v), 'write');
    history.recordVersion({ ...big(1), id: 'other' }, 'write');
    const stats = history.historyStats();
    expect(stats.bytes).toBeLessThanOrEqual(stats.maxBytes);
    expect(history.listVersions('other')).toHaveLength(1); // the version just saved always stays
    const kept = history.listVersions('main').map((e) => e.version);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(20);
    expect(kept[0]).toBe(20);
    expect(history.maxHistoryBytes({ BOARD_HISTORY_MAX_MB: 'nope' })).toBe(history.DEFAULT_MAX_MB * 1024 * 1024);
    expect(history.maxHistoryBytes({ BOARD_HISTORY_MAX_MB: '-1' })).toBe(history.DEFAULT_MAX_MB * 1024 * 1024);
  });

  it('forgets deleted boards after the retention period, at the next maintenance run', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      // A deleted board's older versions go with its last one, not only the 'delete' row.
      history.recordVersion({ ...board(1), id: 'gone' }, 'write');
      history.recordVersion({ ...board(2), id: 'gone' }, 'write');
      history.recordVersion({ ...board(3), id: 'gone' }, 'delete');
      // Deleted long ago but created again since: its newest row is a write, nothing expires.
      history.recordVersion({ ...board(1), id: 'back' }, 'delete');
      history.recordVersion({ ...board(2), id: 'back' }, 'write');
      history.recordVersion({ ...board(1), id: 'old-write' }, 'write');
      vi.setSystemTime(new Date('2026-01-20T00:00:00.000Z'));
      history.recordVersion({ ...board(1), id: 'recent' }, 'delete');
      vi.setSystemTime(new Date('2026-02-15T00:00:00.000Z'));
      // Every MAINTENANCE_EVERY writes, and on open.
      for (let v = 1; v <= history.MAINTENANCE_EVERY; v++) history.recordVersion(board(v), 'write');
      expect(history.listVersions('gone')).toEqual([]);
      expect(history.latestVersion('gone')).toBe(0);
      expect(history.listVersions('back')).toHaveLength(2);
      expect(history.listVersions('old-write')).toHaveLength(1);
      expect(history.listVersions('recent')).toHaveLength(1);
      expect(history.latestVersion('main')).toBe(history.MAINTENANCE_EVERY);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the latest version cached and forgets it on purge', () => {
    history.recordVersion(board(4), 'write');
    expect(history.latestVersion('main')).toBe(4);
    history.recordVersion(board(7), 'write');
    expect(history.latestVersion('main')).toBe(7);
    history.recordVersion(board(5), 'write'); // an older version saved late does not lower it
    expect(history.latestVersion('main')).toBe(7);
    history.purgeVersions('main');
    expect(history.latestVersion('main')).toBe(0);
    expect(history.historyStats().versions).toBe(0);
  });

  it('replaces a version saved twice without counting its size twice', () => {
    const saved = big(1);
    history.recordVersion(saved, 'write');
    const once = history.historyStats().bytes;
    history.recordVersion(saved, 'write');
    expect(history.historyStats().bytes).toBe(once);
  });
});

const count = (id: string) => Number(history.historyDatabase().prepare('SELECT COUNT(*) AS n FROM board_history WHERE board = ?').get(id)?.n);

describe('history write path', () => {
  it('runs in WAL mode with synchronous=NORMAL', () => {
    const db = history.historyDatabase();
    expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal');
    expect(Number(db.prepare('PRAGMA synchronous').get()?.synchronous)).toBe(1);
  });

  it('stores queued saves in queue order and counts them before they land', async () => {
    const saves = [1, 2, 3].map((v) => history.queueVersion(board(v, `T${v}`), 'write', 'agent'));
    expect(history.latestVersion('main')).toBe(3); // a queued version is never handed out again
    expect(count('main')).toBe(0);
    await Promise.all(saves);
    expect(count('main')).toBe(3);
    expect(history.listVersions('main').map((e) => [e.version, e.title, e.author])).toEqual([
      [3, 'T3', 'agent'],
      [2, 'T2', 'agent'],
      [1, 'T1', 'agent'],
    ]);
  });

  it('lets readers see a queued save at once, without storing it twice', async () => {
    const saving = history.queueVersion(board(1, 'Queued'), 'write');
    expect(JSON.parse(history.readVersion('main', 1)!)).toMatchObject({ title: 'Queued' });
    history.recordVersion(board(2), 'write');
    await saving;
    expect(history.listVersions('main').map((e) => e.version)).toEqual([2, 1]);
    expect(history.historyStats().versions).toBe(2);
  });

  it('flushes pending saves for stats, flushHistory and closeHistory', async () => {
    const first = history.queueVersion(board(1), 'write');
    expect(history.historyStats().versions).toBe(1);
    const second = history.queueVersion(board(2), 'write');
    history.flushHistory();
    expect(count('main')).toBe(2);
    const third = history.queueVersion(board(3), 'write');
    history.closeHistory();
    history.flushHistory(); // nothing open: a no-op
    await Promise.all([first, second, third]);
    expect(history.listVersions('main').map((e) => e.version)).toEqual([3, 2, 1]);
  });

  it('drops queued saves of a purged board', async () => {
    const saving = history.queueVersion(board(1), 'write');
    const other = history.queueVersion({ ...board(1), id: 'other' }, 'write');
    history.purgeVersions('main');
    await Promise.all([saving, other]);
    expect(history.listVersions('main')).toEqual([]);
    expect(history.latestVersion('main')).toBe(0);
    expect(history.listVersions('other')).toHaveLength(1);
  });

  it('rolls a failed save back: the queued promise rejects and a flushing reader logs it', async () => {
    history.recordVersion(board(1), 'write');
    history.historyDatabase().exec("CREATE TRIGGER refuse BEFORE INSERT ON board_history BEGIN SELECT RAISE(ABORT, 'refused'); END");
    await expect(history.queueVersion(board(2), 'write')).rejects.toThrow('refused');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const saving = history.queueVersion(board(3), 'write');
    expect(history.readVersion('main', 3)).toBeNull();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not save history of main'), 'refused');
    await saving; // already handled by the reader: the queue skips it
    expect(() => history.recordVersion(board(4), 'write')).toThrow('refused');
    expect(history.historyDatabase().isTransaction).toBe(false);
    expect(history.listVersions('main').map((e) => e.version)).toEqual([1]);
    expect(history.historyStats().versions).toBe(1);
  });
});
