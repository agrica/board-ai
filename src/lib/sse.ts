/** A Server-Sent Events response fed by a subscribe function; cleans up when the client goes away. */
export function sseResponse(
  request: Request,
  start: (send: (event: string, data: unknown) => void) => Promise<() => void> | (() => void),
): Response {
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
  };

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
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

      const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      // retry: how long EventSource waits before reconnecting, e.g. after a dev server restart.
      write('retry: 2000\n\n');
      try {
        const release = await start(send);
        if (closed) return release();
        unsubscribe = release;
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
