/**
 * The checks every state-changing request from the board page goes through (contract C2). The board
 * has no login, so what stands between a malicious web page and these routes is:
 * - Origin present and the same loopback origin as the request: browsers always send it on a POST and
 *   scripts cannot forge it. Requiring the same host and port also refuses another local web app.
 * - Content-Type application/json and the custom X-Board-Action header: an HTML form can send neither,
 *   and a cross-origin fetch with them needs a CORS preflight that this server never grants.
 * - A small body cap, read without trusting Content-Length.
 * proxy.ts already refuses non-loopback Host headers (DNS rebinding) for every route.
 */

export const ACTION_BODY_LIMIT = 16 * 1024;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const text = (status: number, message: string, headers?: Record<string, string>) =>
  new Response(message, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });

function sameLoopbackOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host') ?? new URL(request.url).host;
  if (!origin) return false;
  try {
    const from = new URL(origin);
    return (from.protocol === 'http:' || from.protocol === 'https:') && LOOPBACK.has(from.hostname) && from.host === host;
  } catch {
    return false;
  }
}

/** Reads at most limit bytes; null when the body is longer. */
async function readLimited(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** The parsed JSON body of a board action, or the response refusing it. */
export async function readAction(request: Request): Promise<{ body: unknown } | { response: Response }> {
  if (!sameLoopbackOrigin(request)) return { response: text(403, 'Forbidden origin') };
  const type = request.headers.get('content-type') ?? '';
  if (!/^application\/json\s*(;|$)/i.test(type)) return { response: text(415, 'Content-Type must be application/json') };
  if (request.headers.get('x-board-action') !== '1') return { response: text(403, 'Missing X-Board-Action header') };
  const raw = await readLimited(request, ACTION_BODY_LIMIT);
  if (raw === null) return { response: text(413, 'Body too large (16 KB max)') };
  try {
    return { body: JSON.parse(raw) };
  } catch {
    return { response: text(400, 'Body is not valid JSON') };
  }
}

export { text as textResponse };
