import { describe, expect, it, vi } from 'vitest';
import { openStreams, sseEvent, sseResponse } from './sse';

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, needle: string) {
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes(needle)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  return text;
}

describe('sseResponse', () => {
  it('streams events with SSE headers and cleans up on abort', async () => {
    const abort = new AbortController();
    const unsubscribe = vi.fn<() => void>();
    let push: ((event: string, data: unknown) => void) | undefined;
    const response = sseResponse(new Request('http://127.0.0.1/stream', { signal: abort.signal }), (send) => {
      send('board', { id: 'main' });
      push = send;
      return unsubscribe;
    });

    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    expect(await readUntil(reader, 'main')).toContain('event: board\ndata: {"id":"main"}\n\n');

    push?.('board', { id: 'next' });
    expect(await readUntil(reader, 'next')).toContain('"next"');

    abort.abort();
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
    push?.('board', { id: 'after' }); // ignored once closed, must not throw
  });

  it('releases the subscription when the client leaves while start() is still running', async () => {
    const abort = new AbortController();
    const unsubscribe = vi.fn<() => void>();
    let resolveStart: (() => void) | undefined;
    const response = sseResponse(new Request('http://127.0.0.1/stream', { signal: abort.signal }), async () => {
      await new Promise<void>((resolve) => (resolveStart = resolve));
      return unsubscribe;
    });
    const reader = response.body!.getReader();
    void reader.read();
    await vi.waitFor(() => expect(resolveStart).toBeDefined());
    abort.abort();
    resolveStart!();
    await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledOnce());
  });

  it('errors the stream when start() fails', async () => {
    const response = sseResponse(new Request('http://127.0.0.1/stream'), async () => {
      throw new Error('boom');
    });
    const reader = response.body!.getReader();
    await expect(readUntil(reader, 'never')).rejects.toThrow('boom');
  });
});

describe('stream limits', () => {
  const limits = { perChannel: 2, total: 3 };
  const openOne = (channel: string) => {
    const abort = new AbortController();
    const response = sseResponse(new Request('http://127.0.0.1/stream', { signal: abort.signal }), () => () => {}, { channel, limits });
    return { response, abort };
  };

  it('answers 429 past the per-channel and the global limit, and frees a slot when a client leaves', async () => {
    const a1 = openOne('a');
    const a2 = openOne('a');
    expect([a1.response.status, a2.response.status]).toEqual([200, 200]);
    const a3 = openOne('a');
    expect(a3.response.status).toBe(429);
    expect(a3.response.headers.get('retry-after')).toBe('10');
    const b1 = openOne('b');
    expect(b1.response.status).toBe(200);
    expect(openOne('c').response.status).toBe(429); // 3 open in total
    expect(openStreams()).toBe(3);
    expect(openStreams('a')).toBe(2);

    a1.abort.abort();
    await vi.waitFor(() => expect(openStreams('a')).toBe(1));
    a1.abort.abort(); // a second abort does not count twice
    expect(openStreams()).toBe(2);
    const a4 = openOne('a');
    expect(a4.response.status).toBe(200);
    for (const s of [a2, b1, a4]) s.abort.abort();
    await vi.waitFor(() => expect(openStreams()).toBe(0));
    expect(openStreams('b')).toBe(0);
  });

  it('frees the slot when the reader cancels or start() fails', async () => {
    const response = sseResponse(new Request('http://127.0.0.1/stream'), () => () => {}, { channel: 'x', limits });
    await response.body!.cancel();
    expect(openStreams('x')).toBe(0);
    const failing = sseResponse(new Request('http://127.0.0.1/stream'), async () => {
      throw new Error('boom');
    }, { channel: 'x', limits });
    await expect(readUntil(failing.body!.getReader(), 'never')).rejects.toThrow('boom');
    expect(openStreams('x')).toBe(0);
  });
});

describe('sseEvent', () => {
  it('serializes an object once per event name and formats primitives', () => {
    const data = { id: 'main' };
    const stringify = vi.spyOn(JSON, 'stringify');
    expect(sseEvent('board', data)).toBe('event: board\ndata: {"id":"main"}\n\n');
    expect(sseEvent('board', data)).toBe(sseEvent('board', data));
    expect(sseEvent('patch', data)).toBe('event: patch\ndata: {"id":"main"}\n\n');
    expect(stringify.mock.calls.filter(([value]) => value === data)).toHaveLength(2);
    expect(sseEvent('board', null)).toBe('event: board\ndata: null\n\n');
  });
});
