/** A Server-Sent Events response fed by a subscribe function; cleans up when the client goes away. */
export function sseResponse(
  request: Request,
  start: (send: (event: string, data: unknown) => void) => Promise<() => void> | (() => void),
): Response {
  const encoder = new TextEncoder();
  let cleanup: (() => void) | undefined;
  let closed = false;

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
      const send = (event: string, data: unknown) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      write('retry: 2000\n\n');
      const unsubscribe = await start(send);
      const ping = setInterval(() => write(': ping\n\n'), 15_000);
      cleanup = () => {
        closed = true;
        clearInterval(ping);
        unsubscribe();
      };
      request.signal.addEventListener('abort', () => {
        cleanup?.();
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
    cancel() {
      cleanup?.();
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
