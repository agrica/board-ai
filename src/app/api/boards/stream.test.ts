import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPatch, type BoardPatch } from '@/lib/board/diff';
import type { BoardT } from '@/lib/board/schema';
import { freshStore } from '@/test/fresh-store';

let ctx: Awaited<ReturnType<typeof freshStore>>;
const aborts: AbortController[] = [];

beforeEach(async () => {
  ctx = await freshStore();
});
afterEach(async () => {
  for (const abort of aborts.splice(0)) abort.abort();
  await ctx.cleanup();
});

/**
 * Opens a stream and returns a reader of its events, in order: next() checks the very next event,
 * so an extra or reordered event fails the test instead of being skipped. "feedback" events (acks,
 * sent after each snapshot) are skipped unless asked for: most tests are about the board itself.
 */
function open(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async next(event: string): Promise<unknown> {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          // retry: and : ping blocks carry no event.
          const match = /^event: (.*)\ndata: (.*)$/.exec(block);
          if (!match) continue;
          if (match[1] === 'feedback' && event !== 'feedback') continue;
          if (match[1] !== event) throw new Error(`expected "${event}" but the next event is "${match[1]}"`);
          return JSON.parse(match[2]!);
        }
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream ended before "${event}"`);
        buffer += decoder.decode(value, { stream: true });
      }
    },
  };
}

const request = (url: string) => {
  const abort = new AbortController();
  aborts.push(abort);
  return new Request(url, { signal: abort.signal });
};

async function get(id: string) {
  const { GET } = await import('./[id]/stream/route');
  return GET(request(`http://127.0.0.1:3333/api/boards/${id}/stream`), { params: Promise.resolve({ id }) });
}

const long = (c: string) => c.repeat(64);
const card = (id: string) => ({ id, title: 'T', content: { type: 'markdown' as const, markdown: 'x' } });

describe('GET /api/boards/[id]/stream', () => {
  it('refuses an invalid id', async () => {
    expect((await get('Bad Id')).status).toBe(400);
  });

  it('sends the current board, then each change as a patch that rebuilds it', async () => {
    await ctx.store.configureBoard('main', { title: 'Main' });
    const stream = open(await get('main'));
    const first = (await stream.next('board')) as BoardT;
    expect(first).toMatchObject({ id: 'main', version: 1 });
    await ctx.store.putCards('main', [{ id: 'a', title: 'A', content: { type: 'markdown', markdown: 'x' } }]);
    const patch = (await stream.next('patch')) as BoardPatch;
    expect(patch).toMatchObject({ fromVersion: 1, version: 2, upsert: [{ id: 'a' }] });
    expect(applyPatch(first, patch)).toEqual(await ctx.store.getBoard('main'));
  });

  it('sends a full board when the patch would not be smaller', async () => {
    await ctx.store.putCards('main', [card(long('a')), card(long('b')), card(long('c'))]);
    const stream = open(await get('main'));
    await stream.next('board');
    await ctx.store.applyBoard('main', { cards: [card('d')], prune: true });
    expect(await stream.next('board')).toMatchObject({ version: 2, cards: [{ id: 'd' }] });
  });

  it('sends a snapshot for a deleted board', async () => {
    await ctx.store.configureBoard('main', { title: 'Main' });
    const stream = open(await get('main'));
    await stream.next('board');
    await ctx.store.deleteBoard('main');
    expect(await stream.next('board')).toBeNull();
  });

  it('sends null for a board that does not exist yet', async () => {
    const stream = open(await get('later'));
    expect(await stream.next('board')).toBeNull();
  });

  it('sends changes made during the first read as one snapshot, after the first one', async () => {
    await ctx.store.configureBoard('main', { title: 'Before' });
    const actual = ctx.store;
    // The read resolves only after two writes landed, so both events are held behind the snapshot.
    vi.doMock('@/lib/board/store', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@/lib/board/store')>()),
      getBoard: async (id: string) => {
        const snapshot = await actual.getBoard(id);
        await actual.configureBoard(id, { title: 'During' });
        await actual.putCards(id, [card('a')]);
        return snapshot;
      },
    }));
    try {
      const stream = open(await get('main'));
      expect(await stream.next('board')).toMatchObject({ title: 'Before', version: 1 });
      expect(await stream.next('board')).toMatchObject({ title: 'During', version: 3, cards: [{ id: 'a' }] });
      await ctx.store.patchCard('main', 'a', { title: 'A2' });
      expect(await stream.next('patch')).toMatchObject({ fromVersion: 3, version: 4 });
    } finally {
      vi.doUnmock('@/lib/board/store');
    }
  });

  it('sends a failure event for a broken board file', async () => {
    await writeFile(path.join(ctx.dir, 'broken.json'), '{ nope');
    const stream = open(await get('broken'));
    expect(await stream.next('failure')).toMatchObject({ message: expect.stringContaining('not valid JSON') });
  });
});

describe('stream sharing and limits', () => {
  it('serializes each change once for all subscribers', async () => {
    await ctx.store.configureBoard('main', { title: 'Main' });
    const streams = await Promise.all(Array.from({ length: 5 }, async () => open(await get('main'))));
    for (const stream of streams) await stream.next('board');
    const stringify = vi.spyOn(JSON, 'stringify');
    const board = await ctx.store.putCards('main', [card('a')]);
    const patches = (await Promise.all(streams.map((stream) => stream.next('patch')))) as BoardPatch[];
    expect(new Set(patches.map((p) => p.version))).toEqual(new Set([board.version]));
    // The store writes the file with JSON.stringify(board, null, 2); events use the one-argument form.
    const forEvents = stringify.mock.calls.filter((args) => args.length === 1 && (args[0] === board || (args[0] as BoardPatch)?.fromVersion !== undefined));
    expect(forEvents).toHaveLength(2); // the patch once, the board once (to compare sizes)
  });

  it('answers 429 once a board has 32 open streams', async () => {
    const { openStreams, STREAM_LIMITS } = await import('@/lib/sse');
    const responses = await Promise.all(Array.from({ length: STREAM_LIMITS.perChannel }, () => get('busy')));
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(openStreams('board:busy')).toBe(STREAM_LIMITS.perChannel);
    expect((await get('busy')).status).toBe(429);
    expect((await get('other')).status).toBe(200);
    for (const abort of aborts.splice(0)) abort.abort();
    await vi.waitFor(() => expect(openStreams('board:busy')).toBe(0));
    expect((await get('busy')).status).toBe(200);
  });
});

describe('GET /api/boards/stream', () => {
  it('sends the board list, then a refreshed list after a change', async () => {
    const { GET } = await import('./stream/route');
    const stream = open(await GET(request('http://127.0.0.1:3333/api/boards/stream')));
    expect(await stream.next('boards')).toEqual([]);
    await ctx.store.configureBoard('main', { title: 'Main' });
    expect(await stream.next('boards')).toMatchObject([{ id: 'main', title: 'Main', cardCount: 0 }]);
  });
});
