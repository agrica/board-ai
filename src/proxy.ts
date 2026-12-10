import { NextResponse, type NextRequest } from 'next/server';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function hostname(value: string): string | null {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return null;
  }
}

/**
 * The page policy. Board content is user and agent data rendered as Markdown, tables, SVG...:
 * the CSP is the backstop if some of it ever slipped through as markup. Scripts only run with
 * this request's nonce (Next.js reads it from the request's CSP header and stamps its own
 * scripts); 'strict-dynamic' lets those load the page chunks. Styles keep 'unsafe-inline':
 * Astryx, recharts and KaTeX set inline style attributes, which a nonce cannot cover.
 * Dev needs 'unsafe-eval' for React's debugging stacks (per the Next.js CSP guide), never prod.
 */
export function contentSecurityPolicy(nonce: string, dev = process.env.NODE_ENV === 'development'): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** 128 random bits, base64: unguessable per response, as a CSP nonce must be. */
function newNonce(): string {
  return btoa(crypto.randomUUID());
}

/**
 * The board is a local tool: answer only requests addressed to a loopback host (stops DNS
 * rebinding) and coming from a loopback page, if from a page at all. `Origin: null` (sandboxed
 * frames, file:// pages) is refused like any foreign origin: no local page sends it.
 * Every answer then gets the CSP; pages are all rendered per request, so the nonce reaches them.
 */
export function proxy(request: NextRequest) {
  const host = hostname(request.headers.get('host') ?? '');
  if (!host || !LOOPBACK.has(host)) return new NextResponse('Forbidden host', { status: 403 });
  const origin = request.headers.get('origin');
  if (origin) {
    const from = hostname(origin);
    if (!from || !LOOPBACK.has(from)) return new NextResponse('Forbidden origin', { status: 403 });
  }
  const nonce = newNonce();
  const policy = contentSecurityPolicy(nonce);
  const headers = new Headers(request.headers);
  // Next.js takes the nonce for its scripts from the request's CSP header; x-nonce is for our own
  // server components, should one ever need to render a <Script>.
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
