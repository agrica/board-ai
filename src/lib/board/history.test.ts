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
