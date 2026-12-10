// Starts the standalone build for Playwright's webServer, the way the release folder runs it.
// next build leaves .next/static out of .next/standalone (it expects a CDN); server.js serves the
// assets itself once they sit next to it, so copy them first or every page loads unstyled and inert.
import { cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const standalone = new URL('.next/standalone/', root);

if (!existsSync(new URL('server.js', standalone))) {
  console.error('No .next/standalone build found: run "pnpm build" first (or unset E2E_SKIP_BUILD).');
  process.exit(1);
}
await cp(new URL('.next/static/', root), new URL('.next/static/', standalone), { recursive: true });
if (existsSync(new URL('public/', root))) await cp(new URL('public/', root), new URL('public/', standalone), { recursive: true });

// Loopback only, like start.mjs in the release: the server has no authentication.
process.env.HOSTNAME = '127.0.0.1';
await import(new URL('server.js', standalone).href);
