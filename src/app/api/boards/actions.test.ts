import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ACTION_BODY_LIMIT } from '../action-guard';
import { freshStore } from '@/test/fresh-store';

let ctx: Awaited<ReturnType<typeof freshStore>>;
beforeEach(async () => {
  ctx = await freshStore();
});
afterEach(async () => {
  await ctx.cleanup();
});

const BASE = 'http://127.0.0.1:3333';
const GOOD = { host: '127.0.0.1:3333', origin: BASE, 'content-type': 'application/json', 'x-board-action': '1' };

function post(url: string, body: unknown, headers: Record<string, string | undefined> = {}) {
  const merged = Object.fromEntries(Object.entries({ ...GOOD, ...headers }).filter(([, v]) => v !== undefined)) as Record<string, string>;
  return new Request(BASE + url, { method: 'POST', headers: merged, body: typeof body === 'string' ? body : JSON.stringify(body) });
}

async function ack(board: string, body: unknown, headers?: Record<string, string | undefined>) {
  const { POST } = await import('./[id]/feedback/route');
  return POST(post('/api/boards/' + board + '/feedback', body, headers), { params: Promise.resolve({ id: board }) });
}

async function answer(board: string, card: string, body: unknown, headers?: Record<string, string | undefined>) {
  const { POST } = await import('./[id]/cards/[card]/answer/route');
  return POST(post('/api/boards/' + board + '/cards/' + card + '/answer', body, headers), { params: Promise.resolve({ id: board, card }) });
}

async function exportBoard(board: string, query: string) {
  const { GET } = await import('./[id]/export/route');
  return GET(new Request(BASE + '/api/boards/' + board + '/export' + query), { params: Promise.resolve({ id: board }) });
}

const alert = { id: 'a', title: 'Alert', content: { type: 'alert' as const, status: 'error' as const, message: 'Disk full' } };
const prompt = {
  id: 'ask',
  title: 'Question',
  content: {
    type: 'prompt' as const,
    question: 'Deploy?',
    fields: [
      { id: 'go', kind: 'choice' as const, label: 'Go', options: ['yes', 'no'], required: true },
      { id: 'note', kind: 'text' as const, label: 'Note', max: 10 },
    ],
  },
};

describe('board action requests (CSRF checks)', () => {
  beforeEach(async () => {
    await ctx.store.putCards('b', [alert]);
  });

  it.each([
    ['no Origin', { origin: undefined }, 403],
    ['a foreign Origin', { origin: 'https://evil.example' }, 403],
    ['another local port', { origin: 'http://127.0.0.1:8080' }, 403],
    ['Origin null', { origin: 'null' }, 403],
    ['a non-http Origin', { origin: 'file://127.0.0.1:3333' }, 403],
    ['a form content type', { 'content-type': 'application/x-www-form-urlencoded' }, 415],
    ['text/plain', { 'content-type': 'text/plain' }, 415],
    ['no X-Board-Action', { 'x-board-action': undefined }, 403],
    ['a wrong X-Board-Action', { 'x-board-action': 'yes' }, 403],
  ])('refuses %s', async (_label, headers, status) => {
    const response = await ack('b', { card: 'a', kind: 'ack' }, headers);
    expect(response.status).toBe(status);
    expect(await ctx.store.getBoard('b')).toBeTruthy();
    const { listFeedback } = await import('@/lib/board/feedback');
    expect(listFeedback('b')).toEqual([]);
  });

  it('accepts a JSON content type with a charset, from localhost too', async () => {
    expect((await ack('b', { card: 'a', kind: 'ack' }, { 'content-type': 'application/json; charset=utf-8' })).status).toBe(204);
    expect((await ack('b', { card: 'a', item: 'x', kind: 'ack' }, { host: 'localhost:3333', origin: 'http://localhost:3333' })).status).toBe(204);
  });

  it('refuses a body over 16 KB, declared or not, and invalid JSON', async () => {
    const big = JSON.stringify({ card: 'a', kind: 'ack', pad: 'x'.repeat(ACTION_BODY_LIMIT) });
    expect((await ack('b', big)).status).toBe(413);
    // A body without Content-Length (streamed) is counted as it is read.
    const { POST } = await import('./[id]/feedback/route');
    const streamed = new Request(BASE + '/api/boards/b/feedback', {
      method: 'POST',
      headers: GOOD,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(big));
          controller.close();
        },
      }),
      duplex: 'half',
    } as RequestInit);
    expect((await POST(streamed, { params: Promise.resolve({ id: 'b' }) })).status).toBe(413);
    expect((await ack('b', '{ nope')).status).toBe(400);
  });
});

describe('POST /api/boards/[id]/feedback', () => {
  it('stores an ack once, outside the board, and streams the list', async () => {
    const board = await ctx.store.putCards('b', [alert]);
    const { GET } = await import('./[id]/stream/route');
    const abort = new AbortController();
    const stream = await GET(new Request(BASE + '/api/boards/b/stream', { signal: abort.signal }), { params: Promise.resolve({ id: 'b' }) });
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const nextFeedback = async (): Promise<unknown> => {
      for (;;) {
        const match = /event: feedback\ndata: (.*)\n\n/.exec(buffer);
        if (match) {
          buffer = buffer.slice(match.index + match[0].length);
          return JSON.parse(match[1]!);
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('stream ended');
        buffer += decoder.decode(value, { stream: true });
      }
    };
    try {
      expect(await nextFeedback()).toEqual([]);
      expect((await ack('b', { card: 'a', kind: 'ack' })).status).toBe(204);
      expect(await nextFeedback()).toMatchObject([{ card: 'a', kind: 'ack', at: expect.any(String) }]);
      expect((await ack('b', { card: 'a', kind: 'ack' })).status).toBe(204);
      expect((await ctx.store.getBoard('b'))!.version).toBe(board.version);
    } finally {
      abort.abort();
    }
  });

  it('refuses an unknown card, an invalid body or id, and a broken board', async () => {
    await ctx.store.putCards('b', [alert]);
    expect((await ack('b', { card: 'zz', kind: 'ack' })).status).toBe(404);
    expect((await ack('none', { card: 'a', kind: 'ack' })).status).toBe(404);
    expect((await ack('b', { card: 'a', kind: 'like' })).status).toBe(400);
    expect((await ack('Bad Id', { card: 'a', kind: 'ack' })).status).toBe(400);
    await writeFile(path.join(ctx.dir, 'broken.json'), '{ nope');
    expect((await ack('broken', { card: 'a', kind: 'ack' })).status).toBe(409);
  });

  it('forgets the acks of a deleted board', async () => {
    const { addFeedback, listFeedback } = await import('@/lib/board/feedback');
    await ctx.store.putCards('b', [alert]);
    addFeedback('b', { card: 'a', kind: 'ack' });
    await ctx.store.deleteBoard('b');
    expect(listFeedback('b')).toEqual([]);
  });
});

describe('POST /api/boards/[id]/cards/[card]/answer', () => {
  beforeEach(async () => {
    await ctx.store.putCards('b', [prompt, alert]);
  });

  it('stores a valid answer through the store and returns the card', async () => {
    const response = await answer('b', 'ask', { values: { go: 'yes', note: 'ok' } });
    expect(response.status).toBe(200);
    const card = await response.json();
    expect(card).toMatchObject({ id: 'ask', content: { state: 'answered', answer: { values: { go: 'yes', note: 'ok' }, at: expect.any(String) } } });
    expect((await ctx.store.getBoard('b'))!.cards[0]).toEqual(card);
    const [last] = await ctx.store.boardHistory('b', 1);
    expect(last).toMatchObject({ reason: 'user', author: 'user' });
  });

  it('answers 409 to a second answer or a card that is not a prompt', async () => {
    expect((await answer('b', 'ask', { values: { go: 'no' } })).status).toBe(200);
    expect((await answer('b', 'ask', { values: { go: 'yes' } })).status).toBe(409);
    expect((await answer('b', 'a', { values: {} })).status).toBe(409);
  });

  it('refuses values that do not fit the fields, with the reason', async () => {
    const missing = await answer('b', 'ask', { values: { note: 'x' } });
    expect(missing.status).toBe(400);
    expect(await missing.text()).toContain('"Go" is required');
    expect((await answer('b', 'ask', { values: { go: 'maybe' } })).status).toBe(400);
    expect((await answer('b', 'ask', { values: { go: 'yes', note: 'far too long here' } })).status).toBe(400);
    expect((await answer('b', 'ask', { values: { go: { nested: true } } })).status).toBe(400);
    expect((await answer('b', 'ask', { values: { go: 'yes' }, extra: 1 })).status).toBe(400);
    expect((await answer('b', 'ask', { values: { go: 'yes' } }, { origin: undefined })).status).toBe(403);
  });

  it('answers 404 for an unknown board or card, 400 for bad ids, 409 for a broken file', async () => {
    expect((await answer('b', 'zz', { values: {} })).status).toBe(404);
    expect((await answer('none', 'ask', { values: {} })).status).toBe(404);
    expect((await answer('b', 'Bad Id', { values: {} })).status).toBe(400);
    await writeFile(path.join(ctx.dir, 'broken.json'), '{ nope');
    expect((await answer('broken', 'ask', { values: {} })).status).toBe(409);
  });
});

describe('GET /api/boards/[id]/export', () => {
  beforeEach(async () => {
    await ctx.store.applyBoard('b', {
      title: 'Export',
      cards: [alert, { id: 't', title: 'Table', content: { type: 'table', columns: [{ key: 'n', header: 'Name' }], rows: [{ n: '=HYPERLINK("x")' }] } }],
    });
  });

  it('exports Markdown, for the board or one card', async () => {
    const response = await exportBoard('b', '?format=md');
    expect(response.headers.get('content-type')).toContain('text/markdown');
    expect(response.headers.get('content-disposition')).toContain('b.md');
    const md = await response.text();
    expect(md).toContain('# Export');
    expect(md).toContain('> [!danger] Disk full');
    const one = await (await exportBoard('b', '?card=t')).text();
    expect(one).toContain('### Table');
    expect(one).not.toContain('Disk full');
  });

  it('exports one card as CSV with formulas neutralized', async () => {
    const response = await exportBoard('b', '?format=csv&card=t');
    expect(response.headers.get('content-type')).toContain('text/csv');
    const csv = await response.text();
    expect(csv).toContain('Name\r\n"\'=HYPERLINK(""x"")"\r\n');
  });

  it('answers JSON errors', async () => {
    const cases: [string, string, number][] = [
      ['b', '?format=pdf', 400],
      ['b', '?format=csv', 400],
      ['b', '?format=csv&card=a', 400],
      ['b', '?card=zz', 404],
      ['b', '?card=Bad', 400],
      ['none', '', 404],
      ['Bad Id', '', 400],
    ];
    for (const [board, query, status] of cases) {
      const response = await exportBoard(board, query);
      expect({ url: board + query, status: response.status }).toEqual({ url: board + query, status });
      expect(await response.json()).toHaveProperty('error');
    }
    await writeFile(path.join(ctx.dir, 'broken.json'), '{ nope');
    expect((await exportBoard('broken', '')).status).toBe(409);
  });
});
