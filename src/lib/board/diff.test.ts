import { describe, expect, it } from 'vitest';
import { applyPatch, diffBoards } from './diff';
import type { BoardT, CardT } from './schema';

const card = (id: string, value = 1): CardT => ({ id, title: id, content: { type: 'kpi', value }, updatedAt: 't0' });
const board = (cards: CardT[], extra: Partial<BoardT> = {}): BoardT => ({
  id: 'main',
  title: 'Main',
  columns: 12,
  sections: [],
  cards,
  createdAt: 't0',
  updatedAt: 't0',
  version: 1,
  ...extra,
});

describe('diffBoards', () => {
  it('does not resend a card whose fields only came back in another order', () => {
    const before = board([card('a')]);
    const reordered = { updatedAt: 't0', content: { value: 1, type: 'kpi' }, title: 'a', id: 'a' } as CardT;
    expect(diffBoards(before, board([reordered], { version: 2 })).upsert).toBeUndefined();
  });

  it('lists only what changed, with no order when appending is enough', () => {
    const before = board([card('a'), card('b')]);
    const after = board([card('a'), card('b', 2), card('c')], { version: 2, updatedAt: 't1' });
    const patch = diffBoards(before, after);
    expect(patch).toEqual({ fromVersion: 1, version: 2, updatedAt: 't1', upsert: [card('b', 2), card('c')] });
    expect(applyPatch(before, patch)).toEqual(after);
  });

  it('adds an order when a new card is not last or cards moved', () => {
    const before = board([card('a'), card('b')]);
    const after = board([card('c'), card('b'), card('a')], { version: 2 });
    const patch = diffBoards(before, after);
    expect(patch.order).toEqual(['c', 'b', 'a']);
    expect(applyPatch(before, patch)).toEqual(after);
  });

  it('carries settings, including a removed subtitle', () => {
    const before = board([], { subtitle: 'old' });
    const after = board([], { version: 2, title: 'New' });
    const patch = diffBoards(before, after);
    expect(patch.settings).toEqual({ title: 'New', columns: 12, sections: [] });
    expect(applyPatch(before, patch)).toEqual(after);
    const back = diffBoards(after, { ...after, subtitle: 'again', version: 3 });
    expect(back.settings?.subtitle).toBe('again');
  });

  it('refuses a patch made for another version', () => {
    const patch = diffBoards(board([]), board([card('a')], { version: 2 }));
    expect(applyPatch(board([], { version: 5 }), patch)).toBeNull();
  });
});
