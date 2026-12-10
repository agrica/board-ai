import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshStore } from '@/test/fresh-store';
import { lineKeys, logItem, logLinesByItem, shortHash, staleAcks } from './acks';
import type { BoardT, CardInputT, CardT, FeedbackT } from './schema';

const AT = '2026-12-01T10:00:00.000Z';
const card = (input: CardInputT): CardT => ({ ...input, updatedAt: AT });
const board = (...cards: CardInputT[]): BoardT => ({ id: 'b', title: 'B', columns: 12, sections: [], cards: cards.map(card), createdAt: AT, updatedAt: AT, version: 1 });
const ack = (cardId: string, item?: string): FeedbackT => ({ card: cardId, ...(item !== undefined && { item }), kind: 'ack', at: AT });
const alert = (status: 'warning' | 'error', message = 'Disque plein'): CardInputT => ({ id: 'disk', title: 'Disque', content: { type: 'alert', status, message } });
const status = (nas: 'ok' | 'error', detail?: string): CardInputT => ({
  id: 'svc',
  title: 'Services',
  content: { type: 'status', items: [{ label: 'nas', status: nas, ...(detail && { detail }) }, { label: 'web', status: 'error' }] },
});
const log = (...texts: string[]): CardInputT => ({ id: 'build', title: 'Build', content: { type: 'log', lines: texts.map((text) => ({ text, level: 'error' as const })) } });

describe('log line items', () => {
  it('names a line by a short hash of its content and its rank among identical lines', () => {
    expect(shortHash('boom')).toMatch(/^[0-9a-f]{8}$/);
    const keys = lineKeys([{ text: 'x' }, { text: 'x' }, { text: 'y', level: 'error', time: '10:00' }]);
    expect(keys).toEqual(['["","","x"]#0', '["","","x"]#1', '["10:00","error","y"]#0']);
    expect(logItem(keys[0]!)).toBe('line-' + shortHash(keys[0]!));
    const lines = logLinesByItem(card(log('a', 'b')));
    expect([...lines.values()].map((l) => l.text)).toEqual(['a', 'b']);
    expect(logLinesByItem(card(alert('error'))).size).toBe(0);
    expect(logLinesByItem(undefined).size).toBe(0);
  });
});

describe('staleAcks', () => {
  it("drops the acks of removed cards and of cards whose type changed", () => {
    const before = board(alert('error'), status('error'));
    expect(staleAcks(before, board(status('error')), [ack('disk'), ack('svc', 'nas')])).toEqual([ack('disk')]);
    expect(staleAcks(before, null, [ack('disk')])).toEqual([ack('disk')]);
    expect(staleAcks(before, board({ ...alert('error'), content: { type: 'kpi', value: 1 } }), [ack('disk')])).toEqual([ack('disk')]);
  });

  it('keeps an alert ack while its status and tone stay, drops it when either changes', () => {
    const before = board(alert('error'));
    expect(staleAcks(before, board(alert('error', 'Disque plein à 97 %')), [ack('disk')])).toEqual([]);
    expect(staleAcks(before, board(alert('warning')), [ack('disk')])).toEqual([ack('disk')]);
    expect(staleAcks(before, board({ ...alert('error'), tone: 'error' }), [ack('disk')])).toEqual([ack('disk')]);
  });

  it('drops a status item ack when that item changes status or goes away, not for other items', () => {
    const before = board(status('error'));
    const acks = [ack('svc', 'nas'), ack('svc', 'web')];
    expect(staleAcks(before, board(status('error', 'toujours en panne')), acks)).toEqual([]);
    expect(staleAcks(before, board(status('ok')), acks)).toEqual([ack('svc', 'nas')]);
    expect(staleAcks(before, board({ id: 'svc', title: 'S', content: { type: 'status', items: [{ label: 'web', status: 'error' }] } }), acks)).toEqual([ack('svc', 'nas')]);
  });

  it('drops a log line ack once its line has left the log', () => {
    const before = board(log('a', 'b'));
    const [a, b] = lineKeys([{ text: 'a', level: 'error' }, { text: 'b', level: 'error' }]).map(logItem);
    const acks = [ack('build', a), ack('build', b)];
    expect(staleAcks(before, board(log('a', 'b', 'c')), acks)).toEqual([]);
    expect(staleAcks(before, board(log('b', 'c')), acks)).toEqual([ack('build', a)]);
  });

  it('leaves unchanged cards, unknown cards and other card types alone', () => {
    const before = board(alert('error'), { id: 'k', title: 'K', content: { type: 'kpi', value: 1 } });
    const after = board(alert('error'), { id: 'k', title: 'K2', content: { type: 'kpi', value: 2 } });
    expect(staleAcks(before, after, [ack('disk'), ack('k', 'x'), ack('new')])).toEqual([]);
    expect(staleAcks(null, after, [ack('disk')])).toEqual([]);
    expect(staleAcks(before, after, [])).toEqual([]);
  });
});

describe('acks in the store', () => {
  let ctx: Awaited<ReturnType<typeof freshStore>>;
  let feedback: typeof import('./feedback');
  beforeEach(async () => {
    ctx = await freshStore();
    feedback = await import('./feedback');
  });
  afterEach(async () => {
    await ctx.cleanup();
  });

  it('forgets an ack when its card is removed, so a new card with the same id is not shown as known', async () => {
    await ctx.store.putCards('b', [alert('error')]);
    feedback.addFeedback('b', { card: 'disk', kind: 'ack' });
    const seen = vi.fn<(list: FeedbackT[]) => void>();
    feedback.subscribeFeedback('b', seen);
    await ctx.store.removeCards('b', ['disk']);
    expect(feedback.listFeedback('b')).toEqual([]);
    expect(seen).toHaveBeenCalledWith([]);
    await ctx.store.putCards('b', [alert('error')]);
    expect(feedback.listFeedback('b')).toEqual([]);
  });

  it('forgets a status item ack when the item recovers, keeps it while it stays in error', async () => {
    await ctx.store.putCards('b', [status('error')]);
    feedback.addFeedback('b', { card: 'svc', item: 'nas', kind: 'ack' });
    feedback.addFeedback('b', { card: 'svc', item: 'web', kind: 'ack' });
    await ctx.store.patchCards('b', [{ card: 'svc', ops: [{ op: 'upsert', path: 'items', key: 'label', values: [{ label: 'nas', status: 'error', detail: 'encore' }] }] }]);
    expect(feedback.listFeedback('b').map((f) => f.item)).toEqual(['nas', 'web']);
    await ctx.store.putCards('b', [status('ok')]);
    expect(feedback.listFeedback('b').map((f) => f.item)).toEqual(['web']);
  });

  it('forgets acks made stale by a hand edit of the file', async () => {
    const written = await ctx.store.putCards('b', [alert('error')]);
    feedback.addFeedback('b', { card: 'disk', kind: 'ack' });
    await writeFile(path.join(ctx.dir, 'b.json'), JSON.stringify({ ...written, cards: [] }));
    await vi.waitFor(() => expect(feedback.listFeedback('b')).toEqual([]), { timeout: 5000 });
  });

  it('keeps writing when the acks cannot be read', async () => {
    await ctx.store.putCards('b', [alert('error')]);
    feedback.addFeedback('b', { card: 'disk', kind: 'ack' });
    const history = await import('./history');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    history.historyDatabase().exec('DROP TABLE board_feedback');
    await expect(ctx.store.removeCards('b', ['disk'])).resolves.toMatchObject({ removed: ['disk'] });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not update the acks of b'), expect.any(String));
  });
});
