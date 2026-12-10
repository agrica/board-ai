import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import * as cli from '../../../scripts/board.mjs';
import { freshStore } from '@/test/fresh-store';

/** A Request as Next.js hands it to the route: Node's fetch adds Host on the wire, a bare Request has none. */
export function asServed(url: string, init?: RequestInit): Request {
  const headers = new Headers(init?.headers);
  if (!headers.has('host')) headers.set('host', new URL(url).host);
  return new Request(url, { ...init, headers });
}

/**
 * A fresh store, the real MCP route and a CLI runner that captures its output: the commands run
 * end to end without a server or a terminal.
 */
export async function cliHarness() {
  const ctx = await freshStore();
  const route = await import('@/app/api/mcp/route');
  const work = path.join(path.dirname(ctx.dir), 'work');
  await mkdir(work);
  const io = { out: '', err: '' };
  const fetchRoute = async (url: string, init?: RequestInit) => {
    const request = asServed(url, init);
    return request.method === 'DELETE' ? route.DELETE(request) : route.POST(request);
  };
  const run = (argv: string[], over: cli.RunOptions = {}) =>
    cli.run(argv, {
      fetch: fetchRoute as never,
      stdout: (t: string) => (io.out += t),
      stderr: (t: string) => (io.err += t),
      stdin: async () => '',
      env: {},
      cwd: work,
      ...over,
    });
  return { ctx, work, io, fetchRoute, run, reset: () => Object.assign(io, { out: '', err: '' }) };
}
