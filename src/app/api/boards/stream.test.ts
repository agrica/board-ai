import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

/** Opens a stream and returns a reader that collects events by name. */
function open(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async next(event: string): Promise<unknown> {
      for (;;) {
        const match = new RegExp(`event: ${event}\\ndata: (.*)\\n\\n`).exec(buffer);
        if (match) {
          buffer = buffer.slice(match.index + match[0].length);
          return JSON.parse(match[1]!);
        }
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream ended before "${event}"`);
        buffer += decoder.decode(value);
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

describe('GET /api/boards/[id]/stream', () => {
  it('refuses an invalid id', async () => {
    expect((await get('Bad Id')).status).toBe(400);
  });

  it('sends the current board, then every change', async () => {
    await ctx.store.configureBoard('main', { title: 'Main' });
    const stream = open(await get('main'));
    expect(await stream.next('board')).toMatchObject({ id: 'main', version: 1 });
    await ctx.store.putCards('main', [{ id: 'a', title: 'A', content: { type: 'markdown', markdown: 'x' } }]);
    expect(await stream.next('board')).toMatchObject({ version: 2, cards: [{ id: 'a' }] });
  });

  it('sends null for a board that does not exist yet', async () => {
    const stream = open(await get('later'));
    expect(await stream.next('board')).toBeNull();
  });

  it('sends a failure event for a broken board file', async () => {
    await writeFile(path.join(ctx.dir, 'broken.json'), '{ nope');
    const stream = open(await get('broken'));
    expect(await stream.next('failure')).toMatchObject({ message: expect.stringContaining('not valid JSON') });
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
