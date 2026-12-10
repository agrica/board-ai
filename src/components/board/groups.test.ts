import { describe, expect, it } from 'vitest';
import type { BoardT, CardT } from '@/lib/board/schema';
import { activeCard, blockSpan, cardGroup, groupOf, readTabs, toBlocks, writeTab } from './groups';

const card = (id: string, extra: Record<string, unknown> = {}): CardT => ({ id, title: id.toUpperCase(), updatedAt: 'x', content: { type: 'kpi', value: 1 }, ...extra }) as CardT;

describe('tab groups', () => {
  it('reads the envelope group, ignoring empty or malformed values', () => {
    expect(cardGroup(card('a', { group: 'g' }))).toBe('g');
    expect(cardGroup(card('a', { group: '' }))).toBeUndefined();
    expect(cardGroup(card('a', { group: 3 }))).toBeUndefined();
    expect(cardGroup(card('a'))).toBeUndefined();
  });

  it('puts each group at the place of its first card', () => {
    const blocks = toBlocks([card('a'), card('b', { group: 'g' }), card('c'), card('d', { group: 'g' }), card('e', { group: 'h' }), card('f', { group: 'h' })]);
    expect(blocks.map((b) => (b.kind === 'card' ? b.card.id : `${b.id}:${b.cards.map((c) => c.id).join('+')}`))).toEqual(['a', 'g:b+d', 'c', 'h:e+f']);
  });

  it('shows a group of one as a plain card, and flattens on request', () => {
    expect(toBlocks([card('a', { group: 'g' })])).toEqual([{ kind: 'card', card: card('a', { group: 'g' }) }]);
    expect(toBlocks([card('a', { group: 'g' }), card('b', { group: 'g' })], true).map((b) => b.kind)).toEqual(['card', 'card']);
  });

  it('picks the selected tab when it is still there, else the first', () => {
    const cards = [card('a'), card('b')];
    expect(activeCard(cards, 'b').id).toBe('b');
    expect(activeCard(cards, 'gone').id).toBe('a');
    expect(activeCard(cards, undefined).id).toBe('a');
  });

  it('makes a group as wide as its widest card', () => {
    expect(blockSpan({ kind: 'card', card: card('a') }, 4)).toBe(4);
    expect(blockSpan({ kind: 'card', card: card('a', { span: 6 }) }, 4)).toBe(6);
    expect(blockSpan({ kind: 'group', id: 'g', cards: [card('a', { span: 3 }), card('b', { span: 8 }), card('c')] }, 4)).toBe(8);
  });

  it('reads and writes open tabs in the query string', () => {
    expect(readTabs('?tab.ci=build&tab.bad=../x&q=api&tab.ops=deploy')).toEqual({ ci: 'build', ops: 'deploy' });
    expect(readTabs(new URLSearchParams('tab.x=y'))).toEqual({ x: 'y' });
    expect(writeTab('?q=api&tab.ci=old', 'ci', 'tests')).toBe('?q=api&tab.ci=tests');
    expect(writeTab('', 'ci', 'tests')).toBe('?tab.ci=tests');
  });

  it('finds the group of a card on the board', () => {
    const board = { cards: [card('a', { group: 'g' }), card('b')] } as BoardT;
    expect(groupOf(board, 'a')).toBe('g');
    expect(groupOf(board, 'b')).toBeUndefined();
    expect(groupOf(board, 'zz')).toBeUndefined();
    expect(groupOf(null, 'a')).toBeUndefined();
  });
});
