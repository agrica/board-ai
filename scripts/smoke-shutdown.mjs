// Shutdown smoke test: a board-ai with clients connected stops for real and can start again at once.
// Usage: node scripts/smoke-shutdown.mjs <release folder>   (e.g. release/board-ai-ci, made by package-release.mjs)
// Runs <release>/bin/board-ai.mjs on a free port (never 3333), its data in a temporary BOARD_HOME:
//   1. opens Server-Sent Events streams (the board list stream and, when the endpoint serves one,
//      a GET stream on /api/mcp), which kept the 0.1.3 server half-stopped after Ctrl+C;
//   2. asks for a shutdown: SIGINT on Linux and macOS; on Windows, where a script cannot send a
//      console Ctrl+C to one process (process.kill(pid, 'SIGINT') there is TerminateProcess, which
//      skips every handler), the IPC message the launcher handles through the same shutdown path
//      as SIGINT/SIGBREAK/console close (lib/shutdown.mjs). The signal wiring itself is covered by
//      src/lib/cli/shutdown.test.ts;
//   3. checks the process exits within 5 s and removed its launcher-<port>.lock;
//   4. relaunches at once on the same port, which must answer 200 to an MCP initialize on /api/mcp;
//   5. leaves a lock held by a live process (this script) dated ten minutes ago, as a half-stopped
//      board-ai would: the next launch must take it over and start.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const WIN = process.platform === 'win32';
const EXIT_WITHIN_MS = 5_000;

const releaseArg = process.argv[2];
const bin = releaseArg ? path.resolve(releaseArg, 'bin', 'board-ai.mjs') : '';
if (!releaseArg || !existsSync(bin)) {
  console.error('usage: node scripts/smoke-shutdown.mjs <release folder holding bin/board-ai.mjs>');
  process.exit(2);
}

/** @param {string} message @returns {never} */
function fail(message) {
  throw new Error(message);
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
 * Starts board-ai and waits until it serves the board.
 * @param {string} base
 * @param {number} port
 * @param {string} home
 */
async function start(base, port, home) {
  const child = spawn(process.execPath, [bin, '--port', String(port), '--no-open'], {
    env: { ...process.env, BOARD_HOME: home, BOARD_NO_OPEN: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const run = { child, log: '', exited: new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))) };
  child.stdout?.on('data', (d) => (run.log += d));
  child.stderr?.on('data', (d) => (run.log += d));
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (child.exitCode !== null) fail(`board-ai exited (${child.exitCode}) before answering:\n${run.log}`);
    if (Date.now() > deadline) fail(`board-ai did not answer on ${base} within 120 s:\n${run.log}`);
    try {
      const res = await fetch(base + '/manifest.webmanifest', { signal: AbortSignal.timeout(5_000) });
      if (res.ok) return run;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * MCP initialize on /api/mcp; answers the status and the session headers for later requests.
 * @param {string} base
 */
async function initialize(base) {
  const protocolVersion = '2025-11-25';
  const res = await fetch(base + '/api/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 'smoke-shutdown', version: '1' } } }),
    signal: AbortSignal.timeout(20_000),
  });
  await res.text();
  /** @type {Record<string, string>} */
  const session = { 'mcp-protocol-version': protocolVersion };
  const id = res.headers.get('mcp-session-id');
  if (id) session['mcp-session-id'] = id;
  return { status: res.status, session };
}

/**
 * Opens a stream and keeps reading it in the background; true when it answered 200 as SSE.
 * @param {string} url
 * @param {AbortSignal} signal
 * @param {Record<string, string>} [headers]
 */
async function openStream(url, signal, headers = {}) {
  const res = await fetch(url, { headers: { accept: 'text/event-stream', ...headers }, signal });
  const sse = res.ok && (res.headers.get('content-type') ?? '').startsWith('text/event-stream');
  if (sse && res.body) {
    const reader = res.body.getReader();
    void (async () => {
      try {
        for (;;) if ((await reader.read()).done) return;
      } catch {
        // The server went away: expected.
      }
    })();
  } else await res.body?.cancel();
  return sse;
}

/**
 * Asks board-ai to shut down the way the platform allows, and waits for its exit.
 * @param {{ child: import('node:child_process').ChildProcess, exited: Promise<unknown>, log: string }} run
 */
async function shutdown(run) {
  const began = Date.now();
  if (WIN) run.child.send('board-ai:shutdown');
  else run.child.kill('SIGINT');
  const outcome = await Promise.race([run.exited, new Promise((r) => setTimeout(() => r('timeout'), EXIT_WITHIN_MS))]);
  if (outcome === 'timeout') {
    run.child.kill('SIGKILL');
    fail(`board-ai still runs ${EXIT_WITHIN_MS} ms after the shutdown request:\n${run.log}`);
  }
  return Date.now() - began;
}

const work = await mkdtemp(path.join(os.tmpdir(), 'board-shutdown-'));
const controller = new AbortController();
/** @type {{ child: import('node:child_process').ChildProcess } | undefined} */
let current;
try {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const home = path.join(work, 'home');
  const lockFile = path.join(home, `launcher-${port}.lock`);

  const first = (current = await start(base, port, home));
  const lock = JSON.parse(await readFile(lockFile, 'utf8'));
  if (lock.pid !== first.child.pid || lock.port !== port || typeof lock.startedAt !== 'number') fail(`unexpected lock: ${JSON.stringify(lock)}`);
  if (!(await openStream(base + '/api/boards/stream', controller.signal))) fail('the board list stream did not open');
  const { status, session } = await initialize(base);
  if (status !== 200) fail(`MCP initialize answered ${status}`);
  const mcpStream = await openStream(base + '/api/mcp', controller.signal, session);
  console.log(`board-ai up on ${base} (pid ${first.child.pid}); streams open: board list${mcpStream ? ', /api/mcp' : ' (GET /api/mcp serves no stream)'}`);

  const took = await shutdown(first);
  if (existsSync(lockFile)) fail(`the lock ${lockFile} is still there after the shutdown`);
  console.log(`stopped in ${took} ms via ${WIN ? 'the IPC shutdown message' : 'SIGINT'}, lock removed`);

  const second = (current = await start(base, port, home));
  const again = await initialize(base);
  if (again.status !== 200) fail(`after a restart, MCP initialize answered ${again.status}`);
  console.log('relaunched at once: /api/mcp initialize 200');
  await shutdown(second);

  // A half-stopped board-ai: its process lives (this script stands in for it), its port is silent.
  await writeFile(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now() - 10 * 60_000, port }));
  const third = (current = await start(base, port, home));
  if (!third.log.includes(`process ${process.pid}`)) fail(`no takeover warning naming pid ${process.pid}:\n${third.log}`);
  if (JSON.parse(await readFile(lockFile, 'utf8')).pid !== third.child.pid) fail('the abandoned lock was not taken over');
  console.log('an abandoned lock held by a live process was taken over');
  await shutdown(third);
  console.log('shutdown smoke test passed');
} finally {
  controller.abort();
  if (current && current.child.exitCode === null) current.child.kill('SIGKILL');
  await rm(work, { recursive: true, force: true }).catch(() => {});
}
