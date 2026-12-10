// Packaging smoke test: installs board-ai.tgz the way users do and checks the MCP endpoints answer.
// What scripts/smoke.sh cannot see: it runs the release folder, where .next/node_modules symlinks
// and other files npm pack would drop are still present.
// Usage: node scripts/smoke-package.mjs <board-ai.tgz>
// For each install mode (npm install <tgz> in an empty folder, then npx <tgz>) it:
//   - checks every hashed external the server chunks import (Turbopack's "<package>-<16 hex>" alias,
//     normally a symlink in .next/node_modules) exists in the installed package;
//   - starts board-ai on a free port (never 3333), its data in a temporary BOARD_HOME holding a
//     workspaces.json, without a browser;
//   - POSTs MCP initialize then tools/list to /api/mcp and /api/mcp/<workspace>, each must answer 200;
//   - fails if the server log reports a module that cannot be loaded.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const WIN = process.platform === 'win32';
const WORKSPACE = 'smoke-ws';
/** A specifier Turbopack gives an external package: name, then "-" and 16 hex digits. */
const HASHED = /["']((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)-([0-9a-f]{16})["']/g;
const BAD_LOG = /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Failed to load external module/;

const tgzArg = process.argv[2];
if (!tgzArg || !existsSync(tgzArg)) {
  console.error('usage: node scripts/smoke-package.mjs <board-ai.tgz>');
  process.exit(2);
}
const tgz = path.resolve(tgzArg);

/** @param {string} message @returns {never} */
function fail(message) {
  throw new Error(message);
}

/**
 * npm and npx are .cmd shims on Windows, which only a shell runs: there the command goes as one
 * string, each argument (a path or a flag, never a quote) in double quotes.
 * @param {string} cmd
 * @param {string[]} args
 * @returns {[string, string[], boolean]} command, arguments, shell
 */
function shim(cmd, args) {
  return WIN ? [[cmd, ...args.map((a) => '"' + a + '"')].join(' '), [], true] : [cmd, args, false];
}

/**
 * Runs npm to the end, its output shown.
 * @param {string[]} args
 * @param {string} cwd
 */
function npm(args, cwd) {
  const [command, argv, shell] = shim('npm', args);
  execFileSync(command, argv, { cwd, stdio: 'inherit', shell });
}

/** A free loopback port other than the developer's 3333 and the e2e 3399. @returns {Promise<number>} */
async function freePort() {
  for (;;) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const address = srv.address();
        srv.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
      });
    });
    if (port && port !== 3333 && port !== 3399) return /** @type {number} */ (port);
  }
}

/**
 * Every .js file under dir.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function jsFiles(dir) {
  /** @type {string[]} */
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await jsFiles(full)));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

/**
 * Hashed externals the installed server imports, and those missing from its .next/node_modules.
 * @param {string} pkg installed package folder
 */
async function hashedExternals(pkg) {
  /** @type {Set<string>} */
  const found = new Set();
  for (const f of await jsFiles(path.join(pkg, '.next', 'server'))) {
    for (const m of (await readFile(f, 'utf8')).matchAll(HASHED)) found.add(m[1] + '-' + m[2]);
  }
  const missing = [...found].filter((alias) => !existsSync(path.join(pkg, '.next', 'node_modules', alias, 'package.json')));
  return { found: [...found], missing };
}

/**
 * One MCP POST; answers the status, the body and the response headers.
 * @param {string} url
 * @param {unknown} message
 * @param {Record<string, string>} [extra]
 */
async function post(url, message, extra = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...extra },
    body: JSON.stringify(message),
    signal: AbortSignal.timeout(20_000),
  });
  return { status: res.status, body: await res.text(), headers: res.headers };
}

/**
 * initialize then tools/list on one MCP endpoint, both must answer 200 with a result.
 * @param {string} url
 */
async function checkMcp(url) {
  const protocolVersion = '2025-11-25';
  const init = await post(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'smoke-package', version: '1' } } });
  if (init.status !== 200 || !init.body.includes('"serverInfo"')) fail(`${url} initialize answered ${init.status}: ${init.body.slice(0, 300)}`);
  /** @type {Record<string, string>} */
  const session = { 'mcp-protocol-version': protocolVersion };
  const id = init.headers.get('mcp-session-id');
  if (id) session['mcp-session-id'] = id;
  await post(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, session);
  const list = await post(url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, session);
  if (list.status !== 200 || !list.body.includes('"board_apply"')) fail(`${url} tools/list answered ${list.status}: ${list.body.slice(0, 300)}`);
  console.log(`  ${url}: initialize 200, tools/list 200`);
}

/**
 * Stops the server and every process under it (npx starts a shell, npm and node on Windows).
 * @param {import('node:child_process').ChildProcess} child
 */
function stop(child) {
  if (child.exitCode !== null || !child.pid) return;
  try {
    if (WIN) execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

/**
 * Starts board-ai with one command, waits for it and runs the MCP checks.
 * @param {string} label
 * @param {string} cmd
 * @param {string[]} args
 * @param {string} cwd
 * @param {string} work temporary folder of this run
 */
async function serveAndCheck(label, cmd, args, cwd, work) {
  const port = await freePort();
  const home = path.join(work, 'home-' + label);
  await mkdir(home, { recursive: true });
  // A relative folder is read from the file's folder: the workspace lives inside BOARD_HOME.
  await writeFile(path.join(home, 'workspaces.json'), JSON.stringify({ [WORKSPACE]: 'ws-' + WORKSPACE }) + '\n');
  const base = `http://127.0.0.1:${port}`;
  console.log(`${label}: ${cmd} ${args.join(' ')} on ${base}`);
  const all = [...args, '--port', String(port), '--no-open'];
  const [command, argv, shell] = cmd === process.execPath ? [cmd, all, false] : shim(cmd, all);
  const child = spawn(command, argv, {
    cwd,
    env: { ...process.env, BOARD_HOME: home, BOARD_NO_OPEN: '1' },
    shell,
    detached: !WIN,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout?.on('data', (d) => (log += d));
  child.stderr?.on('data', (d) => (log += d));
  try {
    const deadline = Date.now() + 120_000;
    for (;;) {
      if (child.exitCode !== null) fail(`${label}: board-ai exited (${child.exitCode}) before answering`);
      if (Date.now() > deadline) fail(`${label}: board-ai did not answer on ${base} within 120 s`);
      try {
        const res = await fetch(base + '/', { signal: AbortSignal.timeout(5_000) });
        if (res.ok) break;
      } catch {
        // Not listening yet.
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    await checkMcp(base + '/api/mcp');
    await checkMcp(base + '/api/mcp/' + WORKSPACE);
    if (BAD_LOG.test(log)) fail(`${label}: the server log reports a module that cannot be loaded`);
  } catch (error) {
    console.error('--- server log (' + label + ') ---\n' + log);
    throw error;
  } finally {
    stop(child);
  }
}

const work = await mkdtemp(path.join(os.tmpdir(), 'board-ai-pkg-'));
let ok = false;
try {
  // npm install <tgz> into an empty folder, then run the installed bin.
  const installDir = path.join(work, 'install');
  await mkdir(installDir);
  await writeFile(path.join(installDir, 'package.json'), '{ "name": "smoke-install", "private": true }\n');
  npm(['install', '--no-audit', '--no-fund', '--ignore-scripts', tgz], installDir);
  const pkg = path.join(installDir, 'node_modules', '@agrica', 'board-ai');
  const { found, missing } = await hashedExternals(pkg);
  console.log(`hashed externals in the installed server: ${found.length ? found.join(', ') : 'none'}`);
  if (missing.length) fail('hashed externals missing from the installed package (.next/node_modules): ' + missing.join(', '));
  await serveAndCheck('install', process.execPath, [path.join(pkg, 'bin', 'board-ai.mjs')], installDir, work);

  // npx ./board-ai.tgz as the README says, from a folder of its own: npm resolves the path against the
  // nearest folder holding a package.json or node_modules (a parent's, if this one has none), and an
  // absolute Windows path makes npx exit 0 without running anything.
  const npxDir = path.join(work, 'npx');
  await mkdir(npxDir);
  await writeFile(path.join(npxDir, 'package.json'), '{ "name": "smoke-npx", "private": true }\n');
  await cp(tgz, path.join(npxDir, 'board-ai.tgz'));
  await serveAndCheck('npx', 'npx', ['--yes', './board-ai.tgz'], npxDir, work);
  ok = true;
  console.log('package smoke ok');
} catch (error) {
  console.error('package smoke: ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
} finally {
  // Windows may hold files of a just-killed server for a moment.
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
  if (!ok) process.exitCode = 1;
}
