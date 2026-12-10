// Assembles the release archive folder from a `next build` (output: 'standalone').
// Usage: node scripts/package-release.mjs <version>  →  release/board-ai-<version>/
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const version = process.argv[2] ?? 'dev';
const out = path.join('release', `board-ai-${version}`);

if (!existsSync('.next/standalone/server.js')) {
  console.error('No .next/standalone build found: run "pnpm build" first.');
  process.exit(1);
}
// Turbopack imports a package left external (serverExternalPackages, or Next's own default list)
// under a hashed alias, "<name>-<16 hex>", linked from .next/node_modules. npm pack drops those
// symlinks, so the installed package fails at the first import (0.1.3: every /api/mcp request).
// Bundle the package instead (see next.config.ts); scripts/smoke-package.mjs tests the packed result.
if (existsSync('.next/standalone/.next/node_modules')) {
  console.error('The build has external packages (.next/standalone/.next/node_modules), which npm pack would drop: bundle them instead (next.config.ts).');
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
// The board CLI (git hooks, scripted writes) has no dependencies: it runs from the release as is,
// with its modules in lib/ and the skeleton boards of "board new" in templates/ (lib/../templates).
await cp('scripts/board.mjs', path.join(out, 'board.mjs'));
await cp('scripts/lib', path.join(out, 'lib'), { recursive: true });
await cp('templates', path.join(out, 'templates'), { recursive: true });
// The npx launcher (bin/board-ai.mjs imports ../lib/launcher.mjs, ../board.mjs and ../server.js).
await cp('scripts/bin', path.join(out, 'bin'), { recursive: true });
await cp('LICENSE', path.join(out, 'LICENSE'));
// Never ship local state or tooling folders, even if the build traced them. Keep this list in
// sync with outputFileTracingExcludes in next.config.ts: that one stops tracing, this one is the
// safety net if a future Next.js copies a folder anyway.
for (const dir of ['data', 'coverage', '.tmp', 'graft', '.claude']) await rm(path.join(out, dir), { recursive: true, force: true });

const project = JSON.parse(await readFile('package.json', 'utf8'));
const nodeMin = project.engines?.node ?? 'a current LTS';

/**
 * The release folder is also the package board-ai.tgz attached to each GitHub release (npx runs it
 * from its URL; nothing goes to the npm registry). npm pack never packs
 * node_modules except bundled dependencies, and the standalone server needs its traced
 * node_modules as they are: every top-level package is declared and bundled, at the version
 * found on disk, so installing the package downloads nothing else.
 * @param {string} dir
 * @returns {Promise<Record<string, string>>}
 */
async function bundled(dir) {
  /** @type {Record<string, string>} */
  const deps = {};
  if (!existsSync(dir)) return deps;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const names = entry.name.startsWith('@') ? (await readdir(path.join(dir, entry.name))).map((n) => entry.name + '/' + n) : [entry.name];
    for (const name of names) {
      try {
        deps[name] = JSON.parse(await readFile(path.join(dir, name, 'package.json'), 'utf8')).version;
      } catch {
        // A traced folder without a package.json is not a package npm could declare; it still ships as a file of its parent.
      }
    }
  }
  return deps;
}

const dependencies = await bundled(path.join(out, 'node_modules'));
const npmVersion = /^v?\d+\.\d+\.\d+/.test(version) ? version.replace(/^v/, '') : project.version;
const repository = process.env.GITHUB_REPOSITORY ? { type: 'git', url: 'git+https://github.com/' + process.env.GITHUB_REPOSITORY + '.git' } : undefined;
await writeFile(
  path.join(out, 'package.json'),
  JSON.stringify(
    {
      // Scoped to the repository owner: GitHub Packages only accepts that scope (npx @agrica/board-ai).
      name: project.name,
      version: npmVersion,
      description: project.description,
      license: project.license,
      // Same module type as the project: the standalone server.js is an ES module.
      type: project.type,
      bin: { 'board-ai': 'bin/board-ai.mjs' },
      engines: project.engines,
      ...(repository && { repository }),
      publishConfig: { registry: 'https://npm.pkg.github.com', access: 'public' },
      dependencies,
      bundleDependencies: Object.keys(dependencies),
    },
    null,
    2,
  ) + '\n',
);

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

  node start.mjs              (data in ./data next to this file)
  npx https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz
                              (data in %LOCALAPPDATA%\\board-ai or ~/.local/share/board-ai)

Board:      http://127.0.0.1:3333
MCP server: http://127.0.0.1:3333/api/mcp   (claude mcp add --transport http board http://127.0.0.1:3333/api/mcp)
CLI:        node board.mjs help   (writes to a running board; git hooks: node board.mjs hook install;
            register in Claude: node board.mjs setup [--desktop]; backups: node board.mjs backup)

Environment variables:
  PORT              port to listen on (default 3333; the URLs above follow it)
  BOARD_DATA_DIR    where boards are stored, one JSON file each (default ./data/boards)
  BOARD_HISTORY_DB  saved versions of each board, SQLite (default ./data/history.sqlite in the working folder)
  BOARD_SOURCES     live sources config (default ./data/sources.json in the working folder; absent = feature off)
  BOARD_PUBLIC_URL  board URL returned by the MCP tools (default http://127.0.0.1:<PORT>)
`,
);
console.log(`Release folder ready: ${out}`);
