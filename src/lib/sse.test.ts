import { describe, expect, it, vi } from 'vitest';
import { sseResponse } from './sse';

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
