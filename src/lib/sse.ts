/**
 * Server-Sent Events helpers: one response per subscriber, fed by a subscribe function, with
 * shared serialization and a cap on open streams.
 */

export type Send = (event: string, data: unknown) => void;
/** Writes an already formatted chunk (see sseEvent), so one serialization serves every subscriber. */
export type SendRaw = (chunk: string) => void;

export interface StreamLimits {
  /** Open streams on one channel (one board, the board list). */
  perChannel: number;
  /** Open streams in the whole process. */
  total: number;
}

/**
 * A wall of a dozen tabs needs a few dozen streams; far more means a leak or a page reloading in
 * a loop, and each stream holds a subscription and a timer. Browsers also cap HTTP/1.1
 * connections per host (6), so these limits are about runaway clients, not normal use.
 */
export const STREAM_LIMITS: StreamLimits = { perChannel: 32, total: 128 };

// Counts survive a dev hot reload: streams opened by the previous module version still close
// through this same object.
const KEY = Symbol.for('board-ai.streams');
const g = globalThis as typeof globalThis & { [KEY]?: { total: number; channels: Map<string, number> } };
const open = (g[KEY] ??= { total: 0, channels: new Map() });

/** Open streams, for tests and diagnostics. */
export function openStreams(channel?: string): number {
  return channel === undefined ? open.total : (open.channels.get(channel) ?? 0);
}

const memo = new WeakMap<object, Map<string, string>>();

/**
 * Formats one SSE event. Objects are serialized once per (object, event): every subscriber of a
 * board receives the same board or patch object, so N open pages cost one JSON.stringify, not N.
 * Callers must treat emitted objects as immutable, which the store does (a write builds a new board).
 */
export function sseEvent(event: string, data: unknown): string {
  if (typeof data !== 'object' || data === null) return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  let byEvent = memo.get(data);
  if (!byEvent) memo.set(data, (byEvent = new Map()));
  let chunk = byEvent.get(event);
  if (chunk === undefined) {
    chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    byEvent.set(event, chunk);
  }
  return chunk;
}

export interface SseOptions {
  /** Key the per-channel limit counts on, e.g. "board:main". */
  channel?: string;
  limits?: StreamLimits;
}

/** A Server-Sent Events response fed by a subscribe function; cleans up when the client goes away. */
export function sseResponse(
  request: Request,
  start: (send: Send, sendRaw: SendRaw) => Promise<() => void> | (() => void),
  { channel = '', limits = STREAM_LIMITS }: SseOptions = {},
): Response {
  const inChannel = open.channels.get(channel) ?? 0;
  if (open.total >= limits.total || inChannel >= limits.perChannel) {
    // EventSource gives up on a non-200 answer instead of retrying in a tight loop.
    return new Response('Too many open streams', { status: 429, headers: { 'Retry-After': '10', 'Content-Type': 'text/plain; charset=utf-8' } });
  }
  open.total++;
  open.channels.set(channel, inChannel + 1);
  let counted = true;
  const release = () => {
    if (!counted) return;
    counted = false;
    open.total--;
    const left = (open.channels.get(channel) ?? 1) - 1;
    if (left > 0) open.channels.set(channel, left);
    else open.channels.delete(channel);
  };

  const encoder = new TextEncoder();
  let closed = false;
  let unsubscribe: (() => void) | undefined;
  let ping: NodeJS.Timeout | undefined;

  // Safe to call at any point, including while start() is still awaited: whatever exists is released,
  // and the code after the await sees `closed` and releases the rest.
  const cleanup = () => {
    closed = true;
    clearInterval(ping);
    unsubscribe?.();
    unsubscribe = undefined;
    release();
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const close = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      // Listen before awaiting: an abort fired during start() would otherwise never be seen.
      request.signal.addEventListener('abort', close, { once: true });
      if (request.signal.aborted) return close();

      const send: Send = (event, data) => write(sseEvent(event, data));
      // retry: how long EventSource waits before reconnecting, e.g. after a dev server restart.
      write('retry: 2000\n\n');
      try {
        const stop = await start(send, write);
        if (closed) return stop();
        unsubscribe = stop;
      } catch (error) {
        cleanup();
        controller.error(error);
        return;
      }
      // Keeps idle connections from being dropped by proxies and timeouts.
      ping = setInterval(() => write(': ping\n\n'), 15_000);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
