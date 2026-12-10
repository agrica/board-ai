// Assembles the release archive folder from a `next build` (output: 'standalone').
// Usage: node scripts/package-release.mjs <version>  →  release/board-ai-<version>/
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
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
// The standalone server does not serve these on its own.
await cp('.next/static', path.join(out, '.next/static'), { recursive: true });
if (existsSync('public')) await cp('public', path.join(out, 'public'), { recursive: true });
// Never ship local state, even if the build traced it.
for (const dir of ['data', 'coverage', '.tmp']) await rm(path.join(out, dir), { recursive: true, force: true });

await writeFile(
  path.join(out, 'start.mjs'),
  `// Starts the board on loopback only. Override with PORT / BOARD_DATA_DIR.
process.env.HOSTNAME = '127.0.0.1';
process.env.PORT ??= '3333';
await import('./server.js');
`,
);
await writeFile(
  path.join(out, 'README.txt'),
  `Board AI ${version}

Requires Node.js 22.13 or later.

  node start.mjs

Board:      http://127.0.0.1:3333
MCP server: http://127.0.0.1:3333/api/mcp   (claude mcp add --transport http board http://127.0.0.1:3333/api/mcp)
Boards are stored in ./data/boards (set BOARD_DATA_DIR to change it).
`,
);
console.log(`Release folder ready: ${out}`);
