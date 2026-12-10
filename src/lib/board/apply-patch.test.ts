import { describe, expect, it } from 'vitest';
import type { BoardT, CardT } from '@/lib/board/schema';
import { applyPatch, type BoardPatch } from './diff';

const at = '2026-12-10T08:00:00Z';
const later = '2026-12-10T09:00:00Z';
const card = (id: string, title = id): CardT => ({ id, title, updatedAt: at, content: { type: 'kpi', value: 1 } });
const board: BoardT = {
  id: 'main',
  title: 'Projet',
  subtitle: 'Vue du jour',
  columns: 12,
  sections: [{ id: 'health', title: 'Santé' }],
  cards: [card('a'), card('b'), card('c')],
  createdAt: at,
  updatedAt: at,
  version: 4,
};
const patch = (extra: Partial<BoardPatch>): BoardPatch => ({ fromVersion: 4, version: 5, updatedAt: later, ...extra });

describe('applyPatch', () => {
  it('refuses a patch that does not follow the board shown', () => {
    expect(applyPatch(board, patch({ fromVersion: 3 }))).toBeNull();
    expect(applyPatch(null, patch({}))).toBeNull();
  });

  it('moves the version forward even with no card change', () => {
    const next = applyPatch(board, patch({}));
    expect(next).toMatchObject({ version: 5, updatedAt: later, title: 'Projet', subtitle: 'Vue du jour' });
    expect(next?.cards).toBe(board.cards);
  });

  it('replaces settings and drops a removed subtitle', () => {
    const next = applyPatch(board, patch({ settings: { title: 'Ops', columns: 6, sections: [] } }));
    expect(next).toMatchObject({ title: 'Ops', columns: 6, sections: [] });
    expect(next && 'subtitle' in next).toBe(false);
    expect(applyPatch(board, patch({ settings: { title: 'Ops', subtitle: 'Prod', columns: 12, sections: [] } }))?.subtitle).toBe('Prod');
  });

  it('removes, replaces in place and appends cards without touching the input', () => {
    const next = applyPatch(board, patch({ remove: ['b'], upsert: [card('c', 'C2'), card('d')] }));
    expect(next?.cards.map((c) => [c.id, c.title])).toEqual([
      ['a', 'a'],
      ['c', 'C2'],
      ['d', 'd'],
    ]);
    expect(board.cards.map((c) => c.id)).toEqual(['a', 'b', 'c']);
  });

  it('appends each new card once even if listed twice', () => {
    const next = applyPatch(board, patch({ upsert: [card('d'), card('d', 'D2')] }));
    expect(next?.cards.map((c) => c.title)).toEqual(['a', 'b', 'c', 'D2']);
  });

  it('reorders after upserts and keeps cards the order omits', () => {
    const next = applyPatch(board, patch({ upsert: [card('d')], order: ['d', 'c', 'ghost', 'a'] }));
    expect(next?.cards.map((c) => c.id)).toEqual(['d', 'c', 'a', 'b']);
  });
});
