// Assembles the release archive folder from a `next build` (output: 'standalone').
// Usage: node scripts/package-release.mjs <version>  →  release/board-ai-<version>/
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const version = process.argv[2] ?? 'dev';
const out = path.join('release', `board-ai-${version}`);

if (!existsSync('.next/standalone/server.js')) {
  console.error('No .next/standalone build found: run "pnpm build" first.');
  process.exit(1);
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
// Keep relative symlinks as they are (pnpm's default layout); the release workflow installs
// with node-linker=hoisted so the published archive has none.
await cp('.next/standalone', out, { recursive: true, verbatimSymlinks: true });
// next build leaves public/ and .next/static out of the standalone folder (they belong on a CDN
// by default); server.js serves them itself once they are copied next to it.
await cp('.next/static', path.join(out, '.next/static'), { recursive: true });
if (existsSync('public')) await cp('public', path.join(out, 'public'), { recursive: true });
// The board CLI (git hooks, scripted writes) has no dependencies: it runs from the release as is.
await cp('scripts/board.mjs', path.join(out, 'board.mjs'));
// Never ship local state or tooling folders, even if the build traced them. Keep this list in
// sync with outputFileTracingExcludes in next.config.ts: that one stops tracing, this one is the
// safety net if a future Next.js copies a folder anyway.
for (const dir of ['data', 'coverage', '.tmp', 'graft', '.claude']) await rm(path.join(out, dir), { recursive: true, force: true });

const nodeMin = JSON.parse(await readFile('package.json', 'utf8')).engines?.node ?? 'a current LTS';

await writeFile(
  path.join(out, 'start.mjs'),
  `// Starts the board on loopback only: the server has no authentication, so it must not be
// reachable from the network. Environment:
//   PORT              port to listen on (default 3333)
//   BOARD_DATA_DIR    folder of the board JSON files (default ./data/boards)
//   BOARD_HISTORY_DB  SQLite file of saved board versions (default ./data/history.sqlite in the
//                     working folder, whatever BOARD_DATA_DIR says)
//   BOARD_SOURCES     live sources config (default ./data/sources.json in the working folder,
//                     whatever BOARD_DATA_DIR says; absent = feature off)
//   BOARD_PUBLIC_URL  base URL the MCP tools hand out for a board, when it is reached through
//                     another address than http://127.0.0.1:<PORT> (a tunnel, a proxy)
process.env.HOSTNAME = '127.0.0.1';
process.env.PORT ??= '3333';
await import('./server.js');
`,
);
await writeFile(
  path.join(out, 'README.txt'),
  `Board AI ${version}

Requires Node.js ${nodeMin}.

  node start.mjs

Board:      http://127.0.0.1:3333
MCP server: http://127.0.0.1:3333/api/mcp   (claude mcp add --transport http board http://127.0.0.1:3333/api/mcp)
CLI:        node board.mjs help   (writes to a running board; git hooks: node board.mjs hook install)

Environment variables:
  PORT              port to listen on (default 3333; the URLs above follow it)
  BOARD_DATA_DIR    where boards are stored, one JSON file each (default ./data/boards)
  BOARD_HISTORY_DB  saved versions of each board, SQLite (default ./data/history.sqlite in the working folder)
  BOARD_SOURCES     live sources config (default ./data/sources.json in the working folder; absent = feature off)
  BOARD_PUBLIC_URL  board URL returned by the MCP tools (default http://127.0.0.1:<PORT>)
`,
);
console.log(`Release folder ready: ${out}`);
