import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshStore } from '@/test/fresh-store';
import type { BoardT, CardInputT } from './schema';
import { inWorkspace, type Workspace } from './workspace';

let ctx: Awaited<ReturnType<typeof freshStore>>;
beforeEach(async () => {
  ctx = await freshStore();
});
afterEach(async () => {
  await ctx.cleanup();
});

const prompt = (question = 'Supprimer la branche prod ?', extra: Record<string, unknown> = {}): CardInputT => ({
  id: 'ask',
  title: 'Question',
  content: { type: 'prompt', question, fields: [{ id: 'ok', kind: 'checkbox', label: 'Oui' }], ...extra },
});
const contentOf = (board: BoardT, id = 'ask') => board.cards.find((c) => c.id === id)!.content as Record<string, unknown>;
const fake = { state: 'answered', answer: { values: { ok: true }, at: '2026-12-01T10:00:00.000Z' } };

describe('prompt answers belong to the user', () => {
  it('ignores state and answer sent by a writer, with a warning', async () => {
    const put = await ctx.store.putCards('b', [prompt(undefined, fake)]);
    expect(contentOf(put)).not.toHaveProperty('answer');
    expect(contentOf(put)).not.toHaveProperty('state');
    expect(ctx.store.changesOf(put)?.warnings).toEqual([expect.stringMatching(/state and answer were ignored/)]);
    const applied = await ctx.store.applyBoard('c', { cards: [prompt(undefined, fake)] });
    expect(contentOf(applied)).not.toHaveProperty('answer');
  });

  it('refuses a patch that sets an answer, and lets a writer clear one to ask again', async () => {
    await ctx.store.putCards('b', [prompt()]);
    await expect(ctx.store.patchCards('b', [{ card: 'ask', content: fake }])).rejects.toThrow(/written by the board when the user answers/);
    await expect(ctx.store.patchCards('b', [{ card: 'ask', content: { state: 'answered' } }])).rejects.toThrow(/"state" is written by the board/);
    await ctx.store.answerPrompt('b', 'ask', { ok: true });
    const reopened = await ctx.store.patchCards('b', [{ card: 'ask', content: { state: null, answer: null } }]);
    expect(contentOf(reopened)).not.toHaveProperty('answer');
    // Clearing only one of them clears both: an answer without "answered" would be invalid.
    await ctx.store.answerPrompt('b', 'ask', { ok: true });
    expect(contentOf(await ctx.store.patchCards('b', [{ card: 'ask', content: { answer: null } }]))).not.toHaveProperty('state');
  });

  it('keeps the answer when the same prompt is sent again, and reopens a changed one', async () => {
    await ctx.store.applyBoard('b', { cards: [prompt()] });
    await ctx.store.answerPrompt('b', 'ask', { ok: true });
    const again = await ctx.store.applyBoard('b', { cards: [prompt()] });
    expect(contentOf(again)).toMatchObject({ state: 'answered', answer: { values: { ok: true } } });
    expect(ctx.store.changesOf(again)?.warnings).toEqual([expect.stringMatching(/Kept the user's answer to prompt "ask"/)]);
    const changed = await ctx.store.putCards('b', [prompt('Supprimer la branche staging ?')]);
    expect(contentOf(changed)).not.toHaveProperty('answer');
    expect(ctx.store.changesOf(changed)?.warnings).toEqual([expect.stringMatching(/open again/)]);
  });

  it('reopens a prompt whose question is patched, but not for envelope changes', async () => {
    await ctx.store.putCards('b', [prompt()]);
    await ctx.store.answerPrompt('b', 'ask', { ok: true });
    const titled = await ctx.store.patchCards('b', [{ card: 'ask', title: 'Autre titre' }]);
    expect(contentOf(titled)).toHaveProperty('answer');
    const patched = await ctx.store.patchCards('b', [{ card: 'ask', content: { question: 'Et maintenant ?' } }]);
    expect(contentOf(patched)).not.toHaveProperty('answer');
    expect(ctx.store.changesOf(patched)?.warnings).toEqual([expect.stringMatching(/open again/)]);
  });
});

describe('a patch that changes nothing', () => {
  it('keeps the version and the card, unless it sends staleAfter', async () => {
    const card: CardInputT = { id: 'k', title: 'Clé', content: { type: 'markdown', markdown: 'a' } };
    const put = await ctx.store.putCards('b', [card]);
    const same = await ctx.store.patchCards('b', [{ card: 'k', title: 'Clé', content: { markdown: 'a' } }]);
    expect(same.version).toBe(put.version);
    expect(same.cards[0]!.updatedAt).toBe(put.cards[0]!.updatedAt);
    const changed = await ctx.store.patchCards('b', [{ card: 'k', content: { markdown: 'b' } }]);
    expect(changed.version).toBe(put.version + 1);
    const refreshed = await ctx.store.patchCards('b', [{ card: 'k', staleAfter: 60 }]);
    expect(refreshed.version).toBe(changed.version + 1);
  });
});

describe('deleteBoard with expectedVersion', () => {
  it('deletes at the confirmed version and refuses once a queued write changed the board', async () => {
    await ctx.store.putCards('b', [prompt()]);
    // The write is queued before the delete: the delete must see its version, not the cached one.
    const write = ctx.store.configureBoard('b', { title: 'Changé' });
    await expect(ctx.store.deleteBoard('b', { expectedVersion: 1 })).rejects.toThrow(/changed \(version 2, you expected 1\); nothing was deleted/);
    await write;
    expect(await ctx.store.getBoard('b')).toMatchObject({ title: 'Changé' });
    expect(await ctx.store.deleteBoard('b', { expectedVersion: 2 })).toBe(true);
    await expect(ctx.store.deleteBoard('none', { expectedVersion: 3 })).rejects.toThrow(/version 0/);
  });
});

/** A server restart: fresh module state over the same data folder and history file. */
async function restart() {
  await ctx.store.disposeStore();
  const history = await import('./history');
  history.closeHistory();
  delete (globalThis as { __boardStore?: unknown }).__boardStore;
  vi.resetModules();
  const store = await import('@/lib/board/store');
  // freshStore's cleanup disposes the store it imported: stop this one's watcher too.
  const cleanup = ctx.cleanup;
  ctx = { ...ctx, store, cleanup: async () => (await store.disposeStore(), cleanup()) };
}

async function handEdit(title: string) {
  const board = (await ctx.store.getBoard('main'))!;
  const onBoard = vi.fn<(board: BoardT | null) => void>();
  const off = ctx.store.subscribe('main', onBoard);
  // The file keeps the version it had: the edit is numbered in memory only.
  await writeFile(path.join(ctx.dir, 'main.json'), JSON.stringify({ ...board, title }));
  await vi.waitFor(() => expect(onBoard).toHaveBeenCalled(), { timeout: 5000 });
  off();
  return onBoard.mock.calls[0]![0]!;
}

const historyRows = async () => (await ctx.store.boardHistory('main')).map((r) => [r.version, r.reason, r.title]);

describe('hand edits and history keys', () => {
  it('saves a reloaded board above the highest saved version instead of over an older row', async () => {
    const v1 = await ctx.store.configureBoard('main', { title: 'One' });
    for (const title of ['Two', 'Three', 'Four']) await ctx.store.configureBoard('main', { title });
    await ctx.store.disposeStore();
    // An old copy (version 1) put back while the server was stopped, then edited by hand once it runs.
    await writeFile(path.join(ctx.dir, 'main.json'), JSON.stringify({ ...v1, title: 'Old copy' }));
    // Version 1 already names "One" in history: the old copy is numbered above the saved rows.
    expect(await ctx.store.getBoard('main')).toMatchObject({ version: 4, title: 'Old copy' });
    const onBoard = vi.fn<(board: BoardT | null) => void>();
    ctx.store.subscribe('main', onBoard);
    // The watcher starts lazily with the first read: an edit written before it is up goes unseen, so write again
    // until the change is reported (the same content each time, so only the first one that is seen counts).
    const edited = JSON.stringify({ ...v1, title: 'Edited' });
    await vi.waitFor(
      async () => {
        if (!onBoard.mock.calls.length) await writeFile(path.join(ctx.dir, 'main.json'), edited);
        expect(onBoard).toHaveBeenCalled();
      },
      { timeout: 10_000, interval: 500 },
    );
    const rows = await ctx.store.boardHistory('main');
    expect(rows.map((r) => [r.version, r.title])).toEqual([
      [4, 'Old copy'],
      [3, 'Three'],
      [2, 'Two'],
      [1, 'One'],
    ]);
    expect(onBoard.mock.calls[0]![0]).toMatchObject({ title: 'Edited', version: 5 });
  });

  it('keeps refusing a stale expectedVersion after a hand edit and a restart', async () => {
    await ctx.store.configureBoard('main', { title: 'Agent' });
    expect(await handEdit('User')).toMatchObject({ version: 2, title: 'User' });
    await restart();
    // The file still says version 1, which history holds as "Agent": the board is read as version 2.
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(path.join(ctx.dir, 'main.json'), 'utf8')).version).toBe(1);
    expect(await ctx.store.getBoard('main')).toMatchObject({ version: 2, title: 'User' });
    await expect(ctx.store.configureBoard('main', { title: 'Stale' }, { expectedVersion: 1 })).rejects.toThrow(/changed \(version 2, you expected 1/);
    const next = await ctx.store.configureBoard('main', { subtitle: 'ok' }, { expectedVersion: 2 });
    expect(next).toMatchObject({ version: 3, title: 'User' });
    expect(await historyRows()).toEqual([
      [2, 'write', 'User'],
      [1, 'write', 'Agent'],
    ]);
    // Each saved version names one content: version 1 is still the agent's.
    expect(await ctx.store.restoreBoard('main', 1)).toMatchObject({ version: 4, title: 'Agent' });
  });

  it('does not replace a saved version when deleting after a hand edit and a restart', async () => {
    await ctx.store.configureBoard('main', { title: 'Agent' });
    await handEdit('User');
    await restart();
    await expect(ctx.store.deleteBoard('main', { expectedVersion: 1 })).rejects.toThrow(/version 2/);
    expect(await ctx.store.deleteBoard('main')).toBe(true);
    expect(await historyRows()).toEqual([
      [2, 'delete', 'User'],
      [1, 'write', 'Agent'],
    ]);
  });

  it('files a delete snapshot above a row saved by another process for the same version', async () => {
    await ctx.store.configureBoard('main', { title: 'One' });
    const current = await ctx.store.configureBoard('main', { title: 'Two' });
    // A CLI script sharing the history file saved a row under the version the server has cached.
    const history = await import('./history');
    history.recordVersion({ ...current, title: 'From the CLI' }, 'user');
    await ctx.store.deleteBoard('main');
    expect(await historyRows()).toEqual([
      [3, 'delete', 'Two'],
      [2, 'user', 'From the CLI'],
      [1, 'write', 'One'],
    ]);
  });
});

describe('workspace store state', () => {
  it('starts afresh when a workspace is pointed at another folder', async () => {
    const { mkdir } = await import('node:fs/promises');
    const a = path.join(path.dirname(ctx.dir), 'ws-a');
    const b = path.join(path.dirname(ctx.dir), 'ws-b');
    await Promise.all([mkdir(a), mkdir(b)]);
    const before: Workspace = { name: 'projets', dataDir: a };
    const after: Workspace = { name: 'projets', dataDir: b };
    await inWorkspace(before, () => ctx.store.applyBoard('p', { title: 'Dans A', cards: [] }));
    const seen = vi.fn<(board: BoardT | null) => void>();
    const off = inWorkspace(before, () => ctx.store.subscribe('p', seen));
    expect(await inWorkspace(after, () => ctx.store.getBoard('p'))).toBeNull();
    const written = await inWorkspace(after, () => ctx.store.applyBoard('p', { title: 'Dans B', cards: [] }));
    expect(written.title).toBe('Dans B');
    expect(await inWorkspace(after, () => ctx.store.listBoards())).toEqual([expect.objectContaining({ id: 'p', title: 'Dans B' })]);
    // A subscription made before the move follows the workspace to its new folder.
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ title: 'Dans B' }));
    off();
    expect(inWorkspace(after, () => ctx.store.listenerCount('p'))).toBe(0);
  });

  it('removes a listener when unsubscribing outside the workspace it was added in', async () => {
    const ws: Workspace = { name: 'alpha', dataDir: ctx.dir };
    const off = inWorkspace(ws, () => ctx.store.subscribe('p', () => {}));
    const offList = inWorkspace(ws, () => ctx.store.subscribeList(() => {}));
    const offAll = inWorkspace(ws, () => ctx.store.subscribeAll(() => {}));
    expect(inWorkspace(ws, () => ctx.store.listenerCount('p'))).toBe(1);
    off();
    offList();
    offAll();
    expect(inWorkspace(ws, () => [ctx.store.listenerCount('p'), ctx.store.listenerCount('*'), ctx.store.listenerCount('**')])).toEqual([0, 0, 0]);
  });
});
