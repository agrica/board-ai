import type { NextRequest } from 'next/server';
import { protocolTarget } from './protocol';

/**
 * Target of the manifest's protocol handler: Windows (through Edge or Chrome) opens web+board://<id> links in
 * the installed app as /open?url=web%2Bboard%3A%2F%2F<id>. A valid link goes to the board, anything else home.
 */
export function GET(request: NextRequest) {
  const target = protocolTarget(request.nextUrl.searchParams.get('url')) ?? '/';
  // A relative Location keeps the exact origin the app was installed from: nextUrl rewrites 127.0.0.1 to localhost,
  // another origin, which would take the window out of the app. 303: a plain GET, never cached as permanent.
  return new Response(null, { status: 303, headers: { Location: target } });
}
