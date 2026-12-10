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
    await expect(ctx.store.patchCard('main', 'a', { content: { value: { nested: true } } })).rejects.toThrow(/Card "a" \(kpi\): value/);
    expect((await ctx.store.getBoard('main'))?.version).toBe(1);
  });

  it('rejects unknown content fields instead of storing them', async () => {
    await expect(ctx.store.patchCard('main', 'a', { content: { valeu: 42 } })).rejects.toThrow(/Card "a" \(kpi\).*valeu/);
    expect((await onDisk('main')).cards[0]?.content).toEqual({ type: 'kpi', value: 1 });
  });

  it('removes fields set to null, on the card and in its content', async () => {
    await ctx.store.configureBoard('main', { sections: [{ id: 's', title: 'S' }] });
    await ctx.store.patchCard('main', 'a', { subtitle: 'sub', tone: 'error', section: 's', source: 'cmd', content: { unit: '%' } });
    const board = await ctx.store.patchCard('main', 'a', { subtitle: null, tone: null, section: null, source: null, content: { unit: null } });
    const card = board.cards[0]!;
    for (const key of ['subtitle', 'tone', 'section', 'source'] as const) expect(card[key]).toBeUndefined();
    expect(card.content).toEqual({ type: 'kpi', value: 1 });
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

  it('never duplicates a card listed twice', async () => {
    const board = await ctx.store.moveCards('main', ['b', 'b', 'a']);
    expect(board.cards.map((c) => c.id)).toEqual(['b', 'a', 'c']);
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

  it('deletes a board whose file is broken', async () => {
    await writeFile(path.join(ctx.dir, 'broken.json'), '{ not json');
    await expect(ctx.store.getBoard('broken')).rejects.toThrow(/Board "broken" \(broken.json\) is not valid JSON/);
    expect(await ctx.store.deleteBoard('broken')).toBe(true);
    expect(await ctx.store.getBoard('broken')).toBeNull();
  });
});

describe('listBoards', () => {
  it('lists valid boards, newest first, and skips unreadable files', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'));
    await ctx.store.putCards('old', [kpi('a', 1)]);
    vi.setSystemTime(new Date('2026-01-01T11:00:00Z'));
    await ctx.store.configureBoard('new', { title: 'New' });
    vi.useRealTimers();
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
    // The message reaches the browser and the model: it must not reveal the local folder.
    await expect(ctx.store.getBoard('bad')).rejects.not.toThrow(ctx.dir);
  });
});

describe('validation', () => {
  it('rejects duplicate section ids', async () => {
    await expect(ctx.store.configureBoard('main', { sections: [{ id: 's', title: 'A' }, { id: 's', title: 'B' }] })).rejects.toThrow(/Duplicate section ids: s/);
  });

  it('keeps the previous file and state when the save fails', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    const fs = await import('node:fs/promises');
    // A directory where the temp file should go makes writeFile fail.
    await fs.mkdir(path.join(ctx.dir, `main.json.${process.pid}.tmp`));
    await expect(ctx.store.putCards('main', [kpi('b', 2)])).rejects.toThrow(/Could not save board "main"/);
    expect((await onDisk('main')).cards.map((c) => c.id)).toEqual(['a']);
    expect((await ctx.store.getBoard('main'))?.version).toBe(1);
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

  it('gives a card edited by hand a new updatedAt so the page redraws it', async () => {
    const board = await ctx.store.putCards('main', [kpi('a', 1)]);
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    ctx.store.subscribe('main', onBoard);
    const edited = { ...board, cards: [{ ...board.cards[0]!, content: { type: 'kpi', value: 2 } }] };
    await writeFile(path.join(ctx.dir, 'main.json'), JSON.stringify(edited));
    await vi.waitFor(() => expect(onBoard).toHaveBeenCalled(), { timeout: 5000 });
    const pushed = onBoard.mock.calls[0]![0]!;
    expect(pushed.cards[0]?.content).toEqual({ type: 'kpi', value: 2 });
    expect(pushed.cards[0]?.updatedAt).not.toBe(board.cards[0]?.updatedAt);
  });

  it('does not echo its own writes back through the watcher', async () => {
    await ctx.store.listBoards(); // starts the watcher
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    ctx.store.subscribe('main', onBoard);
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await new Promise((r) => setTimeout(r, 400));
    expect(onBoard).toHaveBeenCalledOnce();
  });

  it('ignores an invalid hand edit and keeps the last good board', async () => {
    await ctx.store.configureBoard('main', { title: 'Good' });
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    ctx.store.subscribe('main', onBoard);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await writeFile(path.join(ctx.dir, 'main.json'), '{ bad');
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('ignored invalid edit'), expect.any(String)), { timeout: 5000 });
    expect(onBoard).not.toHaveBeenCalled();
    expect((await ctx.store.getBoard('main'))?.title).toBe('Good');
  });

  it('pushes null when a board file is deleted by hand', async () => {
    await ctx.store.configureBoard('main', { title: 'Gone soon' });
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    ctx.store.subscribe('main', onBoard);
    const { rm } = await import('node:fs/promises');
    await rm(path.join(ctx.dir, 'main.json'));
    await vi.waitFor(() => expect(onBoard).toHaveBeenCalledWith(null), { timeout: 5000 });
  });
});

describe('applyBoard', () => {
  it('creates a board with settings and cards in one write, in the listed order', async () => {
    const board = await ctx.store.applyBoard('main', {
      title: 'Ops',
      sections: [{ id: 's', title: 'S' }],
      cards: [kpi('b', 2, { section: 's' }), kpi('a', 1)],
    });
    expect(board).toMatchObject({ title: 'Ops', version: 1, sections: [{ id: 's' }] });
    expect(board.cards.map((c) => c.id)).toEqual(['b', 'a']);
    expect(ctx.store.changesOf(board)?.patch.upsert?.map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('puts listed cards first and keeps the others after them unless prune is set', async () => {
    await ctx.store.putCards('main', [kpi('a', 1), kpi('b', 2), kpi('c', 3)]);
    const kept = await ctx.store.applyBoard('main', { cards: [kpi('c', 30), kpi('d', 4)] });
    expect(kept.cards.map((c) => c.id)).toEqual(['c', 'd', 'a', 'b']);
    const pruned = await ctx.store.applyBoard('main', { cards: [kpi('d', 4), kpi('c', 30)], prune: true });
    expect(pruned.cards.map((c) => c.id)).toEqual(['d', 'c']);
    expect(ctx.store.changesOf(pruned)?.patch).toMatchObject({ remove: ['a', 'b'], order: ['d', 'c'] });
    expect(ctx.store.changesOf(pruned)?.patch.upsert).toBeUndefined();
  });

  it('keeps the updatedAt of a card sent again unchanged', async () => {
    const first = await ctx.store.applyBoard('main', { cards: [kpi('a', 1), kpi('b', 2)] });
    await new Promise((r) => setTimeout(r, 5));
    const second = await ctx.store.applyBoard('main', { cards: [{ content: { value: 1, type: 'kpi' }, title: 'a', id: 'a' }, kpi('b', 3)] });
    expect(second.cards[0]?.updatedAt).toBe(first.cards[0]?.updatedAt);
    expect(second.cards[1]?.updatedAt).not.toBe(first.cards[1]?.updatedAt);
    expect(ctx.store.changesOf(second)?.patch.upsert?.map((c) => c.id)).toEqual(['b']);
  });

  it('warns when cards lose their section and rejects bad input without writing', async () => {
    await ctx.store.applyBoard('main', { sections: [{ id: 's', title: 'S' }], cards: [kpi('a', 1, { section: 's' })] });
    const board = await ctx.store.applyBoard('main', { sections: [], cards: [] });
    expect(board.cards[0]?.section).toBeUndefined();
    expect(ctx.store.changesOf(board)?.warnings).toEqual([expect.stringContaining('top group because their section was removed: a')]);
    await expect(ctx.store.applyBoard('main', { cards: [kpi('x', 1), kpi('x', 2)] })).rejects.toThrow(/listed more than once: x/);
    await expect(ctx.store.applyBoard('main', { cards: [kpi('x', 1, { section: 'nope' })] })).rejects.toThrow(/unknown section "nope"/);
    expect((await ctx.store.getBoard('main'))?.version).toBe(2);
  });
});

describe('expectedVersion', () => {
  it('writes when the version matches, 0 meaning a board that does not exist yet', async () => {
    const created = await ctx.store.configureBoard('main', { title: 'A' }, { expectedVersion: 0 });
    expect(created.version).toBe(1);
    const next = await ctx.store.putCards('main', [kpi('a', 1)], { expectedVersion: 1 });
    expect(next.version).toBe(2);
  });

  it('refuses a stale write and leaves the board untouched', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await ctx.store.patchCard('main', 'a', { content: { value: 2 } });
    const stale = { expectedVersion: 1 };
    const message = 'Board "main" changed (version 2, you expected 1); read it again with board_get.';
    await expect(ctx.store.patchCard('main', 'a', { content: { value: 3 } }, stale)).rejects.toThrow(message);
    await expect(ctx.store.applyBoard('main', { cards: [], prune: true }, stale)).rejects.toThrow(message);
    await expect(ctx.store.removeCards('main', ['a'], stale)).rejects.toThrow(message);
    await expect(ctx.store.clearBoard('main', true, stale)).rejects.toThrow(message);
    await expect(ctx.store.moveCards('main', ['a'], stale)).rejects.toThrow(message);
    await expect(ctx.store.configureBoard('other', {}, { expectedVersion: 3 })).rejects.toThrow('(version 0, you expected 3)');
    expect((await onDisk('main')).version).toBe(2);
  });
});

const table = (rows: Record<string, unknown>[]): CardInputT => ({
  id: 't',
  title: 'T',
  content: { type: 'table', columns: [{ key: 'id', header: 'Id' }, { key: 'v', header: 'V' }], rows: rows as never },
});
const rowsOf = (board: BoardT) => {
  const card = board.cards.find((c) => c.id === 't');
  return card?.content.type === 'table' ? card.content.rows : [];
};

describe('patchCards and array ops', () => {
  beforeEach(async () => {
    await ctx.store.putCards('main', [kpi('k', 1, { content: { type: 'kpi', value: 1, sparkline: [1, 2, 3] } }), table([{ id: 'a', v: 1 }])]);
  });

  it('appends and keeps the last N, prepends and keeps the first N', async () => {
    let board = await ctx.store.patchCard('main', 'k', { ops: [{ op: 'append', path: 'sparkline', values: [4, 5], keep: 3 }] });
    expect(board.cards[0]?.content).toMatchObject({ sparkline: [3, 4, 5] });
    board = await ctx.store.patchCard('main', 'k', { ops: [{ op: 'prepend', path: 'sparkline', values: [0], keep: 2 }] });
    expect(board.cards[0]?.content).toMatchObject({ sparkline: [0, 3] });
  });

  it('starts from an empty array when the field is absent', async () => {
    await ctx.store.patchCard('main', 'k', { content: { sparkline: null } });
    const board = await ctx.store.patchCard('main', 'k', { ops: [{ op: 'append', path: 'sparkline', values: [7] }] });
    expect(board.cards[0]?.content).toMatchObject({ sparkline: [7] });
  });

  it('upserts rows by key, replacing a match in place and appending the rest', async () => {
    const board = await ctx.store.patchCard('main', 't', {
      ops: [{ op: 'upsert', path: 'rows', key: 'id', values: [{ id: 'b', v: 2 }, { id: 'a', v: 10 }] }],
    });
    expect(rowsOf(board)).toEqual([
      { id: 'a', v: 10 },
      { id: 'b', v: 2 },
    ]);
  });

  it('removes by key (key values or whole elements) and primitives by value', async () => {
    await ctx.store.patchCard('main', 't', { ops: [{ op: 'append', path: 'rows', values: [{ id: 'b', v: 2 }, { id: 'c', v: 3 }] }] });
    let board = await ctx.store.patchCard('main', 't', { ops: [{ op: 'remove', path: 'rows', key: 'id', values: ['a', { id: 'c' }] }] });
    expect(rowsOf(board)).toEqual([{ id: 'b', v: 2 }]);
    board = await ctx.store.patchCard('main', 't', { ops: [{ op: 'remove', path: 'rows', values: [{ id: 'b', v: 2 }] }] });
    expect(rowsOf(board)).toEqual([]);
    board = await ctx.store.patchCard('main', 'k', { ops: [{ op: 'remove', path: 'sparkline', values: [2] }] });
    expect(board.cards[0]?.content).toMatchObject({ sparkline: [1, 3] });
  });

  it('patches several cards in one write', async () => {
    const board = await ctx.store.patchCards('main', [
      { card: 'k', title: 'Renamed', content: { value: 9 } },
      { card: 't', ops: [{ op: 'append', path: 'rows', values: [{ id: 'z', v: 0 }] }] },
    ]);
    expect(board.version).toBe(2);
    expect(board.cards[0]).toMatchObject({ title: 'Renamed', content: { value: 9 } });
    expect(rowsOf(board)).toHaveLength(2);
    expect(ctx.store.changesOf(board)?.patch.upsert?.map((c) => c.id)).toEqual(['k', 't']);
  });

  it('reports bad ops clearly and writes nothing', async () => {
    const bad = [
      [{ card: 'k', ops: [{ op: 'append', path: 'rows', values: [1] }] }, /Card "k" \(kpi\): ops\[0\] \(append rows\): "rows" is not an array field of a kpi card \(array fields: sparkline\)/],
      [{ card: 't', ops: [{ op: 'upsert', path: 'rows', values: [{ id: 'x' }] }] }, /upsert needs "key"/],
      [{ card: 't', ops: [{ op: 'upsert', path: 'rows', key: 'id', values: [{ v: 1 }] }] }, /values\[0\] has no "id" field/],
      [{ card: 't', ops: [{ op: 'upsert', path: 'rows', key: 'id', values: [], keep: 2 }] }, /"keep" only applies to append and prepend/],
      [{ card: 'k', ops: [{ op: 'append', path: 'sparkline', values: ['x'] }] }, /Card "k" \(kpi\): sparkline/],
      [{ card: 'k', span: 99 }, /Card "k": span/],
    ] as const;
    for (const [patch, error] of bad) {
      await expect(ctx.store.patchCards('main', [{ card: 't', title: 'Changed' }, patch as never])).rejects.toThrow(error);
    }
    const board = await ctx.store.getBoard('main');
    expect(board?.version).toBe(1);
    expect(board?.cards[1]?.title).toBe('T');
  });
});

describe('live patches', () => {
  it('sends subscribers a patch that turns the previous board into the new one', async () => {
    const { applyPatch } = await import('./diff');
    let previous = await ctx.store.configureBoard('main', { title: 'Main', subtitle: 'sub', sections: [{ id: 's', title: 'S' }] });
    const onBoard = vi.fn<(board: BoardT | null, patch?: unknown) => void>();
    ctx.store.subscribe('main', onBoard);
    const steps = [
      () => ctx.store.putCards('main', [kpi('a', 1), kpi('b', 2, { section: 's' })]),
      () => ctx.store.patchCard('main', 'a', { content: { value: 5 } }),
      () => ctx.store.moveCards('main', ['b']),
      () => ctx.store.removeCards('main', ['a']),
      () => ctx.store.configureBoard('main', { subtitle: null, sections: [] }),
      () => ctx.store.clearBoard('main', false),
    ];
    for (const step of steps) {
      await step();
      const [board, patch] = onBoard.mock.calls.at(-1)!;
      expect(patch).toMatchObject({ fromVersion: previous.version, version: board!.version });
      expect(applyPatch(previous, patch as never)).toEqual(board);
      previous = board!;
    }
    expect(onBoard.mock.calls[2]![1]).toMatchObject({ order: ['b', 'a'] });
    expect(onBoard.mock.calls[2]![1]).not.toHaveProperty('upsert');
    expect(onBoard.mock.calls[4]![1]).toMatchObject({ settings: { title: 'Main', sections: [] } });
    expect(onBoard.mock.calls[4]![1]).not.toHaveProperty('settings.subtitle');
  });

  it('sends a snapshot without patch for a new board, a restore and a delete', async () => {
    const onBoard = vi.fn<(board: BoardT | null, patch?: unknown) => void>();
    ctx.store.subscribe('main', onBoard);
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await ctx.store.putCards('main', [kpi('a', 2)]);
    await ctx.store.restoreBoard('main', 1);
    await ctx.store.deleteBoard('main');
    expect(onBoard.mock.calls.map((call) => call.length)).toEqual([1, 2, 1, 1]);
  });
});

describe('history', () => {
  it('keeps each replaced version and restores one as a new version', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await ctx.store.putCards('main', [kpi('a', 2)]);
    await ctx.store.configureBoard('main', { title: 'Renamed' });
    const versions = await ctx.store.boardHistory('main');
    expect(versions.map((v) => [v.version, v.reason, v.title, v.cardCount])).toEqual([
      [2, 'write', 'main', 1],
      [1, 'write', 'main', 1],
    ]);
    const restored = await ctx.store.restoreBoard('main', 1);
    expect(restored).toMatchObject({ version: 4, title: 'main', cards: [{ id: 'a', content: { value: 1 } }] });
    expect(await onDisk('main')).toEqual(restored);
    // The restore saved the state it replaced, so it can be undone.
    expect((await ctx.store.boardHistory('main'))[0]).toMatchObject({ version: 3, title: 'Renamed' });
    expect((await ctx.store.restoreBoard('main', 3)).title).toBe('Renamed');
  });

  it('gives restored cards that differ from the shown ones a new updatedAt', async () => {
    const v1 = await ctx.store.putCards('main', [kpi('a', 1), kpi('b', 1)]);
    await new Promise((r) => setTimeout(r, 5));
    await ctx.store.putCards('main', [kpi('a', 2)]);
    const restored = await ctx.store.restoreBoard('main', 1);
    expect(restored.cards[0]?.updatedAt).not.toBe(v1.cards[0]?.updatedAt);
    expect(restored.cards[1]?.updatedAt).toBe(v1.cards[1]?.updatedAt);
  });

  it('keeps the last version of a deleted board, restores it and keeps counting up', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await ctx.store.putCards('main', [kpi('b', 2)]);
    await ctx.store.deleteBoard('main');
    expect((await ctx.store.boardHistory('main'))[0]).toMatchObject({ version: 2, reason: 'delete', cardCount: 2 });
    const restored = await ctx.store.restoreBoard('main', 2);
    expect(restored.version).toBe(3);
    expect(restored.cards.map((c) => c.id)).toEqual(['a', 'b']);
    await ctx.store.deleteBoard('main');
    expect((await ctx.store.configureBoard('main', {})).version).toBe(4);
  });

  it('stores the database outside the boards folder', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await ctx.store.putCards('main', [kpi('a', 2)]);
    const { readdir, access } = await import('node:fs/promises');
    await access(ctx.historyDb);
    expect((await readdir(ctx.dir)).filter((f) => f.includes('sqlite'))).toEqual([]);
  });

  it('reports a missing or invalid version and an invalid id', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await expect(ctx.store.restoreBoard('main', 7)).rejects.toThrow('Board "main" has no saved version 7. List them with board_history.');
    await expect(ctx.store.boardHistory('../x')).rejects.toThrow(/Invalid id/);
    const history = await import('./history');
    const board = (await ctx.store.getBoard('main'))!;
    history.recordVersion({ ...board, version: 9, columns: 99 }, 'write');
    await expect(ctx.store.restoreBoard('main', 9)).rejects.toThrow(/Saved version 9 of board "main" is no longer valid: columns/);
  });

  it('still writes when the history database cannot be opened', async () => {
    vi.stubEnv('BOARD_HISTORY_DB', ctx.dir); // a folder, not a database file
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await ctx.store.putCards('main', [kpi('a', 1)]);
    const board = await ctx.store.putCards('main', [kpi('a', 2)]);
    expect(board.version).toBe(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not save history of main'), expect.any(String));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not read history of main'), expect.any(String));
  });

  it('saves every replaced version in order for concurrent writes, before each write returns', async () => {
    await ctx.store.putCards('main', [kpi('a', 0)]);
    const write = async (value: number) => {
      const board = await ctx.store.patchCard('main', 'a', { content: { value } });
      // Once a write has returned, the version it replaced is in the history.
      return [board.version, (await ctx.store.boardHistory('main')).some((v) => v.version === board.version - 1)];
    };
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => write(i + 1)));
    expect(results).toEqual([2, 3, 4, 5, 6, 7, 8, 9].map((version) => [version, true]));
    expect((await ctx.store.boardHistory('main')).map((v) => v.version)).toEqual([8, 7, 6, 5, 4, 3, 2, 1]);
    const history = await import('./history');
    expect(JSON.parse(history.readVersion('main', 5)!).cards[0].content.value).toBe(4);
  });

  it('still writes when storing a queued version fails', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    const history = await import('./history');
    history.historyDatabase().exec("CREATE TRIGGER refuse BEFORE INSERT ON board_history BEGIN SELECT RAISE(ABORT, 'refused'); END");
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const board = await ctx.store.putCards('main', [kpi('a', 2)]);
    expect(board.version).toBe(2);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not save history of main'), 'refused');
    expect(await ctx.store.boardHistory('main')).toEqual([]);
  });
});

describe('patching newer card fields', () => {
  it('appends log lines keeping the last N, and sets then clears staleAfter', async () => {
    await ctx.store.putCards('main', [{ id: 'log', title: 'Log', content: { type: 'log', lines: [{ text: 'one' }] } }]);
    const ops = [{ op: 'append' as const, path: 'lines', values: [{ text: 'two' }, { text: 'three', level: 'error' }], keep: 2 }];
    let board = await ctx.store.patchCard('main', 'log', { staleAfter: 60, ops });
    expect(board.cards[0]).toMatchObject({ staleAfter: 60, content: { lines: [{ text: 'two' }, { text: 'three', level: 'error' }] } });
    board = await ctx.store.patchCard('main', 'log', { staleAfter: null });
    expect(board.cards[0]).not.toHaveProperty('staleAfter');
    await expect(ctx.store.patchCard('main', 'log', { staleAfter: 1 })).rejects.toThrow(/Card "log": staleAfter/);
  });
});

const versions = async (id = 'main') => (await ctx.store.boardHistory(id)).map((v) => [v.version, v.reason, v.title]);

describe('audit fixes', () => {
  it('never lets a slow first read put an older board back in the cache', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await ctx.store.disposeStore(); // empty cache, as after a server start
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    vi.resetModules();
    vi.doMock('node:fs/promises', async (importOriginal) => {
      const fs = await importOriginal<typeof import('node:fs/promises')>();
      let first = true;
      const slowRead = (async (...args: Parameters<typeof fs.readFile>) => {
        const data = await fs.readFile(...args);
        if (first) {
          first = false;
          await gate;
        }
        return data;
      }) as typeof fs.readFile;
      return { ...fs, default: { ...fs, readFile: slowRead }, readFile: slowRead };
    });
    try {
      const store = await import('./store');
      const slow = store.getBoard('main');
      await new Promise((r) => setTimeout(r, 20)); // the slow read has its (old) content by now
      const written = await store.putCards('main', [kpi('a', 2)]);
      release();
      await slow;
      expect((await store.getBoard('main'))?.version).toBe(written.version);
      expect((await store.putCards('main', [kpi('a', 3)])).version).toBe(written.version + 1);
    } finally {
      vi.doUnmock('node:fs/promises');
    }
  });

  it('gives a hand edit a new version and keeps the state it replaced', async () => {
    const board = await ctx.store.configureBoard('main', { title: 'Agent' });
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    ctx.store.subscribe('main', onBoard);
    await writeFile(path.join(ctx.dir, 'main.json'), JSON.stringify({ ...board, title: 'User' }));
    await vi.waitFor(() => expect(onBoard).toHaveBeenCalled(), { timeout: 5000 });
    expect(onBoard.mock.calls[0]![0]).toMatchObject({ title: 'User', version: 2 });
    // The agent read version 1: its write must not erase the user's edit.
    await expect(ctx.store.putCards('main', [kpi('a', 1)], { expectedVersion: 1 })).rejects.toThrow(/changed \(version 2/);
    expect(await versions()).toEqual([[1, 'write', 'Agent']]);
    const next = await ctx.store.putCards('main', [kpi('a', 1)], { expectedVersion: 2 });
    expect(next).toMatchObject({ title: 'User', version: 3 });
    expect(await versions()).toEqual([
      [2, 'write', 'User'],
      [1, 'write', 'Agent'],
    ]);
  });

  it('keeps the last version of a board deleted by hand', async () => {
    await ctx.store.configureBoard('main', { title: 'Gone soon' });
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    ctx.store.subscribe('main', onBoard);
    const { rm } = await import('node:fs/promises');
    await rm(path.join(ctx.dir, 'main.json'));
    await vi.waitFor(() => expect(onBoard).toHaveBeenCalledWith(null), { timeout: 5000 });
    expect(await versions()).toEqual([[1, 'delete', 'Gone soon']]);
    expect((await ctx.store.configureBoard('main', {})).version).toBe(2);
  });

  it('never overwrites saved versions when the file goes back to an older version', async () => {
    const v1 = await ctx.store.configureBoard('main', { title: 'One' });
    await ctx.store.configureBoard('main', { title: 'Two' });
    await ctx.store.configureBoard('main', { title: 'Three' });
    await ctx.store.disposeStore();
    await writeFile(path.join(ctx.dir, 'main.json'), JSON.stringify({ ...v1, title: 'Old copy' }));
    const onBoard = vi.fn<(board: BoardT | null, patch?: unknown) => void>();
    ctx.store.subscribe('main', onBoard);
    const next = await ctx.store.configureBoard('main', { title: 'Four' });
    // Saved rows go up to 2 (version 3 was on disk, replaced while the store was not running).
    expect(next.version).toBe(4);
    expect(await versions()).toEqual([
      [3, 'write', 'Old copy'],
      [2, 'write', 'Two'],
      [1, 'write', 'One'],
    ]);
    // The file's version 1 was read as 3 (above the saved rows), so the page holds the version this
    // write replaced and gets a patch.
    expect(onBoard.mock.calls[0]).toHaveLength(2);
  });

  it('saves no version for a write made with history: false', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    const board = await ctx.store.patchCards('main', [{ card: 'a', content: { value: 2 } }], { history: false });
    expect(board.version).toBe(2);
    expect(await versions()).toEqual([]);
  });

  it('keeps the version and the history for a write that changes nothing', async () => {
    const first = await ctx.store.putCards('main', [kpi('a', 1)]);
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    ctx.store.subscribe('main', onBoard);
    const again = await ctx.store.putCards('main', [kpi('a', 1)]);
    expect(again).toBe(first);
    expect(ctx.store.changesOf(again)?.patch).not.toHaveProperty('upsert');
    expect(await versions()).toEqual([]);
    expect(onBoard).not.toHaveBeenCalled();
    expect((await ctx.store.configureBoard('main', {})).version).toBe(1);
  });

  it('gives a card with staleAfter a new updatedAt when it is sent again unchanged', async () => {
    const card = kpi('a', 1, { staleAfter: 60 });
    const first = await ctx.store.putCards('main', [card]);
    await new Promise((r) => setTimeout(r, 5));
    const again = await ctx.store.applyBoard('main', { cards: [card] });
    expect(again.version).toBe(2);
    expect(again.cards[0]?.updatedAt).not.toBe(first.cards[0]?.updatedAt);
    expect(ctx.store.changesOf(again)?.patch.upsert?.map((c) => c.id)).toEqual(['a']);
  });

  it('points to the sections of board_apply for an unknown section', async () => {
    await expect(ctx.store.applyBoard('main', { cards: [kpi('a', 1, { section: 's' })] })).rejects.toThrow(
      'Card "a": unknown section "s". Add it to "sections" in the same board_apply call, or declare it with board_configure (known: none).',
    );
  });

  it('restores a saved version over a file broken by hand, even after a restart', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await ctx.store.putCards('main', [kpi('a', 2)]);
    await ctx.store.disposeStore();
    await writeFile(path.join(ctx.dir, 'main.json'), '{ bad');
    await expect(ctx.store.putCards('main', [kpi('b', 1)])).rejects.toThrow(/not valid JSON/);
    const restored = await ctx.store.restoreBoard('main', 1);
    expect(restored).toMatchObject({ version: 2, cards: [{ id: 'a', content: { value: 1 } }] });
    expect(await onDisk('main')).toEqual(restored);
  });

  it('purges every saved version of a board when deleting it with purge', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    await ctx.store.putCards('main', [kpi('a', 2)]);
    await ctx.store.putCards('other', [kpi('a', 1)]);
    await ctx.store.putCards('other', [kpi('a', 2)]);
    expect(await ctx.store.deleteBoard('main', { purge: true })).toBe(true);
    expect(await versions()).toEqual([]);
    expect(await versions('other')).toHaveLength(1);
    // A board already deleted can still have its history purged.
    await ctx.store.deleteBoard('other');
    expect(await ctx.store.deleteBoard('other', { purge: true })).toBe(false);
    expect(await versions('other')).toEqual([]);
  });

  it('fails a purge it could not do', async () => {
    await ctx.store.putCards('main', [kpi('a', 1)]);
    vi.stubEnv('BOARD_HISTORY_DB', ctx.dir); // a folder, not a database file
    await expect(ctx.store.deleteBoard('main', { purge: true })).rejects.toThrow(/Could not purge the history of board "main"/);
    expect(await ctx.store.getBoard('main')).not.toBeNull();
  });

  it('lists at most the requested number of versions', async () => {
    for (let i = 1; i <= 4; i++) await ctx.store.putCards('main', [kpi('a', i)]);
    expect((await ctx.store.boardHistory('main', 2)).map((v) => v.version)).toEqual([3, 2]);
  });
});
