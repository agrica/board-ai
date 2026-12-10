import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshStore } from '@/test/fresh-store';
import type { BoardT, CardInputT } from './schema';

let ctx: Awaited<ReturnType<typeof freshStore>>;
beforeEach(async () => {
  ctx = await freshStore();
});
afterEach(async () => {
  await ctx.cleanup();
});

const kpi = (id: string, value: number, extra: Partial<CardInputT> = {}): CardInputT => ({ id, title: id, content: { type: 'kpi', value }, ...extra });
const onDisk = async (id: string): Promise<BoardT> => JSON.parse(await readFile(path.join(ctx.dir, `${id}.json`), 'utf8'));

describe('configureBoard', () => {
  it('creates a board with defaults and writes it to disk', async () => {
    const board = await ctx.store.configureBoard('main', { title: 'Main' });
    expect(board).toMatchObject({ id: 'main', title: 'Main', columns: 12, sections: [], cards: [], version: 1 });
    expect(await onDisk('main')).toEqual(board);
  });

  it('updates fields and removes the subtitle with null', async () => {
    await ctx.store.configureBoard('main', { subtitle: 'first' });
    const board = await ctx.store.configureBoard('main', { subtitle: null, columns: 6 });
    expect(board.subtitle).toBeUndefined();
    expect(board.columns).toBe(6);
    expect(board.version).toBe(2);
  });

  it('moves cards of a removed section to the top group', async () => {
    await ctx.store.configureBoard('main', { sections: [{ id: 'a', title: 'A' }] });
    await ctx.store.putCards('main', [kpi('k', 1, { section: 'a' })]);
    const board = await ctx.store.configureBoard('main', { sections: [] });
    expect(board.cards[0]?.section).toBeUndefined();
  });

  it('rejects an invalid board id', async () => {
    await expect(ctx.store.configureBoard('../evil', {})).rejects.toThrow(/Invalid id/);
  });
});

describe('putCards', () => {
  it('creates the board when missing, then replaces cards in place', async () => {
    await ctx.store.putCards('main', [kpi('a', 1), kpi('b', 2)]);
    const board = await ctx.store.putCards('main', [kpi('a', 10), kpi('c', 3)]);
    expect(board.cards.map((c) => [c.id, c.content.type === 'kpi' && c.content.value])).toEqual([
      ['a', 10],
      ['b', 2],
      ['c', 3],
    ]);
    expect(board.cards.every((c) => !Number.isNaN(Date.parse(c.updatedAt)))).toBe(true);
  });

  it('rejects a card in an unknown section and leaves the board unchanged', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await expect(ctx.store.putCards('main', [kpi('b', 2, { section: 'nope' })])).rejects.toThrow(/unknown section "nope"/);
    const board = await ctx.store.getBoard('main');
    expect(board?.cards.map((c) => c.id)).toEqual(['a']);
    expect(board?.version).toBe(1);
  });

  it('serializes concurrent writes to the same board', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => ctx.store.putCards('main', [kpi(`k${i}`, i)])));
    const board = await ctx.store.getBoard('main');
    expect(board?.cards).toHaveLength(20);
    expect(board?.version).toBe(20);
    expect((await onDisk('main')).cards).toHaveLength(20);
  });
});

describe('patchCard', () => {
  beforeEach(async () => {
    await ctx.store.putCards('main', [kpi('a', 1, { title: 'Before' })]);
  });

  it('merges envelope fields and content shallowly', async () => {
    const board = await ctx.store.patchCard('main', 'a', { title: 'After', tone: 'warning', content: { value: 5, unit: '%' } });
    expect(board.cards[0]).toMatchObject({ title: 'After', tone: 'warning', content: { type: 'kpi', value: 5, unit: '%' } });
  });

  it('rejects a patch that would make the card invalid, without writing it', async () => {
    await expect(ctx.store.patchCard('main', 'a', { content: { value: { nested: true } } })).rejects.toThrow(/Change rejected/);
    expect((await ctx.store.getBoard('main'))?.version).toBe(1);
  });

  it('refuses to change the card type', async () => {
    await expect(ctx.store.patchCard('main', 'a', { content: { type: 'markdown' } })).rejects.toThrow(/cannot change a card's type/);
  });

  it('reports unknown cards, sections and boards', async () => {
    await expect(ctx.store.patchCard('main', 'zz', { title: 'x' })).rejects.toThrow(/Card "zz" is not on board/);
    await expect(ctx.store.patchCard('main', 'a', { section: 'nope' })).rejects.toThrow(/Unknown section/);
    await expect(ctx.store.patchCard('other', 'a', { title: 'x' })).rejects.toThrow(/does not exist/);
  });
});

describe('moveCards, removeCards, clearBoard, deleteBoard', () => {
  beforeEach(async () => {
    await ctx.store.configureBoard('main', { sections: [{ id: 's', title: 'S' }] });
    await ctx.store.putCards('main', [kpi('a', 1), kpi('b', 2), kpi('c', 3)]);
  });

  it('moves listed cards first and keeps the others in order', async () => {
    const board = await ctx.store.moveCards('main', ['c', 'a']);
    expect(board.cards.map((c) => c.id)).toEqual(['c', 'a', 'b']);
    await expect(ctx.store.moveCards('main', ['x'])).rejects.toThrow(/Unknown cards: x/);
  });

  it('removes cards and reports the missing ones', async () => {
    const { board, removed, missing } = await ctx.store.removeCards('main', ['b', 'x']);
    expect(removed).toEqual(['b']);
    expect(missing).toEqual(['x']);
    expect(board.cards.map((c) => c.id)).toEqual(['a', 'c']);
  });

  it('clears cards, keeping sections only when asked', async () => {
    expect((await ctx.store.clearBoard('main', true)).sections).toHaveLength(1);
    expect((await ctx.store.clearBoard('main', false)).sections).toHaveLength(0);
  });

  it('deletes the board file', async () => {
    expect(await ctx.store.deleteBoard('main')).toBe(true);
    expect(await ctx.store.getBoard('main')).toBeNull();
    await expect(readFile(path.join(ctx.dir, 'main.json'))).rejects.toThrow(/ENOENT/);
    expect(await ctx.store.deleteBoard('main')).toBe(false);
  });
});

describe('listBoards', () => {
  it('lists valid boards, newest first, and skips unreadable files', async () => {
    await ctx.store.putCards('old', [kpi('a', 1)]);
    await new Promise((r) => setTimeout(r, 5));
    await ctx.store.configureBoard('new', { title: 'New' });
    await writeFile(path.join(ctx.dir, 'broken.json'), '{ not json');
    const boards = await ctx.store.listBoards();
    expect(boards.map((b) => [b.id, b.cardCount])).toEqual([
      ['new', 0],
      ['old', 1],
    ]);
  });

  it('reports an invalid board file clearly', async () => {
    await writeFile(path.join(ctx.dir, 'bad.json'), JSON.stringify({ id: 'bad' }));
    await expect(ctx.store.getBoard('bad')).rejects.toThrow(/is not a valid board/);
  });
});

describe('live updates', () => {
  it('notifies board and list subscribers, and stops after unsubscribe', async () => {
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    const onList = vi.fn<() => void>();
    const off = ctx.store.subscribe('main', onBoard);
    const offList = ctx.store.subscribeList(onList);
    await ctx.store.putCards('main', [kpi('a', 1)]);
    expect(onBoard).toHaveBeenCalledWith(expect.objectContaining({ id: 'main', version: 1 }));
    expect(onList).toHaveBeenCalledTimes(1);
    off();
    offList();
    await ctx.store.putCards('main', [kpi('b', 2)]);
    expect(onBoard).toHaveBeenCalledTimes(1);
    await ctx.store.deleteBoard('main');
    expect(onList).toHaveBeenCalledTimes(1);
  });

  it('pushes hand edits of a board file to subscribers', async () => {
    const board = await ctx.store.configureBoard('main', { title: 'Before' });
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    ctx.store.subscribe('main', onBoard);
    await writeFile(path.join(ctx.dir, 'main.json'), JSON.stringify({ ...board, title: 'Edited by hand' }));
    await vi.waitFor(() => expect(onBoard).toHaveBeenCalledWith(expect.objectContaining({ title: 'Edited by hand' })), { timeout: 5000 });
    expect((await ctx.store.getBoard('main'))?.title).toBe('Edited by hand');
  });
});
