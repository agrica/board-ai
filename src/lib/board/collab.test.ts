import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshStore } from '@/test/fresh-store';
import { applyPatch, diffBoards } from './diff';

let ctx: Awaited<ReturnType<typeof freshStore>>;
beforeEach(async () => {
  ctx = await freshStore();
});
afterEach(async () => {
  await ctx.cleanup();
});

const kpi = (id: string, value = 1) => ({ id, title: id, content: { type: 'kpi' as const, value } });

describe('feedback store', () => {
  it('does not create the database to read or clear nothing', async () => {
    const feedback = await import('./feedback');
    expect(feedback.listFeedback('b')).toEqual([]);
    feedback.clearFeedback('b');
    expect(existsSync(ctx.historyDb)).toBe(false);
  });

  it('keeps the first ack, tells listeners, and trims the oldest past the limit', async () => {
    const feedback = await import('./feedback');
    const seen: unknown[] = [];
    const all: string[] = [];
    const off = feedback.subscribeFeedback('b', (list) => seen.push(list));
    const offAll = feedback.subscribeAllFeedback((board) => all.push(board));
    expect(feedback.addFeedback('b', { card: 'a', kind: 'ack' }, '2026-01-01T00:00:00.000Z')).toBe(true);
    expect(feedback.addFeedback('b', { card: 'a', kind: 'ack' }, '2026-01-02T00:00:00.000Z')).toBe(false);
    expect(feedback.addFeedback('b', { card: 'a', item: 'line 3', kind: 'ack' }, '2026-01-03T00:00:00.000Z')).toBe(true);
    expect(feedback.listFeedback('b')).toEqual([
      { card: 'a', kind: 'ack', at: '2026-01-01T00:00:00.000Z' },
      { card: 'a', item: 'line 3', kind: 'ack', at: '2026-01-03T00:00:00.000Z' },
    ]);
    expect(seen).toHaveLength(2);
    off();
    offAll();
    feedback.addFeedback('b', { card: 'c', kind: 'ack' });
    expect(seen).toHaveLength(2);
    expect(all).toEqual(['b', 'b']);
    for (let i = 0; i < feedback.FEEDBACK_LIMIT; i++) feedback.addFeedback('b', { card: 'n' + i, kind: 'ack' }, new Date(Date.UTC(2027, 0, 1, 0, 0, i)).toISOString());
    const list = feedback.listFeedback('b');
    expect(list).toHaveLength(feedback.FEEDBACK_LIMIT);
    expect(list.some((f) => f.card === 'a')).toBe(false);
    feedback.clearFeedback('b');
    expect(feedback.listFeedback('b')).toEqual([]);
    feedback.clearFeedback('b');
  });
});

describe('write conditions', () => {
  it('reports an invalid time and a card that disappeared, as a retryable conflict', async () => {
    await ctx.store.putCards('b', [kpi('a')]);
    await expect(ctx.store.patchCards('b', [{ card: 'a', title: 'x' }], { ifUnchangedSince: { a: 'yesterday' } })).rejects.toThrow('not an ISO date-time');
    const error = await ctx.store.putCards('b', [kpi('z')], { ifUnchangedSince: { z: new Date().toISOString() } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ctx.store.VersionConflictError);
    expect(error).toBeInstanceOf(ctx.store.CardConflictError);
    expect((error as Error).message).toContain('"z" (no longer on the board)');
  });

  it('records the author and the "user" reason in the history', async () => {
    await ctx.store.putCards('b', [kpi('a')]);
    await ctx.store.patchCards('b', [{ card: 'a', title: 'by cli' }], { author: 'cli' });
    await ctx.store.patchCards('b', [{ card: 'a', title: 'by agent' }], { as: 'agent-1' });
    await ctx.store.patchCards('b', [{ card: 'a', title: 'by user' }], { reason: 'user', author: 'user' });
    const versions = await ctx.store.boardHistory('b');
    expect(versions.map((v) => [v.reason, v.author])).toEqual([
      ['user', 'user'],
      ['write', 'agent-1'],
      ['write', 'cli'],
    ]);
  });

  it('keeps an explicit owner over "as", and lets force prune other owners', async () => {
    await ctx.store.putCards('b', [{ ...kpi('x'), owner: 'beta' }], { as: 'alpha' });
    expect((await ctx.store.getBoard('b'))!.cards[0]!.owner).toBe('beta');
    expect(ctx.store.prunedCards(await ctx.store.getBoard('b'), [], { as: 'alpha' })).toEqual([]);
    expect(ctx.store.prunedCards(await ctx.store.getBoard('b'), [], { as: 'alpha', force: true })).toEqual(['x']);
    expect(ctx.store.prunedCards(null, [])).toEqual([]);
    await ctx.store.applyBoard('b', { cards: [], prune: true }, { as: 'alpha', force: true });
    expect((await ctx.store.getBoard('b'))!.cards).toEqual([]);
  });
});

describe('answerPrompt', () => {
  it('refuses values of the wrong shape and a missing board', async () => {
    await expect(ctx.store.answerPrompt('none', 'ask', {})).rejects.toMatchObject({ status: 404 });
    await expect(ctx.store.answerPrompt('none', 'ask', 'nope')).rejects.toMatchObject({ status: 400 });
  });
});

describe('reportAgent', () => {
  it('keeps a known agent\'s bar without a total, replaces a foreign card and upserts links by href', async () => {
    await ctx.store.putCards('r', [{ id: 'agents-status', title: 'Mine', content: { type: 'markdown', markdown: 'x' } }]);
    await ctx.store.reportAgent('r', { agent: 'a', state: 'running', step: 2, total: 5, message: 'm', links: [{ label: 'PR', href: 'https://x.example/1' }] });
    await ctx.store.reportAgent('r', { agent: 'a', state: 'running', message: 'still', links: [{ label: 'PR #1', href: 'https://x.example/1' }] });
    await ctx.store.reportAgent('r', { agent: 'b', state: 'blocked', message: 'need input' });
    const board = (await ctx.store.getBoard('r'))!;
    const byId = Object.fromEntries(board.cards.map((c) => [c.id, c]));
    expect(byId['agents-status']).toMatchObject({ title: 'Mine', tone: 'warning', content: { type: 'status' } });
    expect(byId['agents-progress']!.content).toMatchObject({ items: [{ label: 'a', value: 2, max: 5 }] });
    expect(byId['agents-links']!.content).toMatchObject({ items: [{ label: 'PR #1', meta: 'a' }] });
    const journal = byId['agents-journal']!.content as { events: { label: string }[] };
    expect(journal.events.map((e) => e.label)).toEqual(['a · running (2/5)', 'a · running', 'b · blocked']);
  });

  it('drops the section of a rearranged card when it no longer exists', async () => {
    await ctx.store.reportAgent('r', { agent: 'a', state: 'done', message: 'ok' });
    await ctx.store.configureBoard('r', { sections: [{ id: 'other', title: 'Other' }] });
    await ctx.store.patchCards('r', [{ card: 'agents-journal', section: 'other' }]);
    await ctx.store.configureBoard('r', { sections: [{ id: 'agents', title: 'Agents' }] });
    await ctx.store.reportAgent('r', { agent: 'a', state: 'done', message: 'again' });
    const board = (await ctx.store.getBoard('r'))!;
    expect(board.cards.find((c) => c.id === 'agents-journal')!.section).toBeUndefined();
  });
});

describe('subscriptions and patches', () => {
  it('tells subscribeAll listeners about every board change with its id', async () => {
    const seen: [string, boolean][] = [];
    const off = ctx.store.subscribeAll((id, board) => seen.push([id, board !== null]));
    await ctx.store.configureBoard('one', { title: 'One' });
    await ctx.store.deleteBoard('one');
    off();
    await ctx.store.configureBoard('two', { title: 'Two' });
    expect(seen).toEqual([
      ['one', true],
      ['one', false],
    ]);
  });

  it('carries the presentation in live patches', async () => {
    const before = await ctx.store.configureBoard('p', { sections: [{ id: 's', title: 'S' }] });
    const after = await ctx.store.configureBoard('p', { present: { section: 's' } });
    const patch = diffBoards(before, after);
    expect(patch.settings?.present).toEqual({ section: 's' });
    expect(applyPatch(before, patch)?.present).toEqual({ section: 's' });
    const ended = await ctx.store.configureBoard('p', { present: null });
    expect(applyPatch(after, diffBoards(after, ended))?.present).toBeUndefined();
  });

  it('keeps writing when the feedback of a deleted board cannot be cleared', async () => {
    const history = await import('./history');
    await ctx.store.configureBoard('d', { title: 'D' });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    history.closeHistory();
    vi.stubEnv('BOARD_HISTORY_DB', ctx.dir);
    expect(await ctx.store.deleteBoard('d')).toBe(true);
    expect(spy).toHaveBeenCalled();
  });
});
