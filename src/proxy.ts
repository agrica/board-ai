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
 * The board is a local tool: answer only requests addressed to a loopback host (stops DNS
 * rebinding) and coming from a loopback page, if from a page at all. `Origin: null` (sandboxed
 * frames, file:// pages) is refused like any foreign origin: no local page sends it.
 */
export function proxy(request: NextRequest) {
  const host = hostname(request.headers.get('host') ?? '');
  if (!host || !LOOPBACK.has(host)) return new NextResponse('Forbidden host', { status: 403 });
  const origin = request.headers.get('origin');
  if (origin) {
    const from = hostname(origin);
    if (!from || !LOOPBACK.has(from)) return new NextResponse('Forbidden origin', { status: 403 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
