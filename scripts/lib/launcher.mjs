/**
 * The board-ai launcher (npx <GitHub release URL of board-ai.tgz>), as functions the bin script wires to the real process (and the
 * tests to fakes). It starts the release server on loopback with the user's data in a stable
 * folder, or forwards any other command to the board CLI. Node only, no dependencies.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { unlinkSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { RELEASE_URL } from './invocation.mjs';

export const NODE_MIN = [24, 0];
export const DEFAULT_PORT = 3333;
/** The "name" of the board's web manifest (src/app/manifest.ts): how a launch recognises a running board-ai. */
export const BOARD_NAME = 'Board AI';

export const LAUNCHER_USAGE = `Usage: board-ai [start] [--port N] [--no-open]
       board-ai data-dir          Print the data folder in use
       board-ai <command> ...     Any board CLI command (board-ai help-cli lists them)

board-ai is run with npx from the GitHub release (nothing is published to npm):
  npx ${RELEASE_URL} [command]

start (the default) serves the board on http://127.0.0.1:<port> only and opens it in the browser.
If a board-ai already answers on that port, it is reused (opened, or its URL printed) and the launch
exits 0; another program on the port is an error: pick a free one with --port N (or PORT=N).
--no-open (or BOARD_NO_OPEN=1) starts without opening a browser, e.g. from a logon task.
Data goes to BOARD_HOME if set, else %LOCALAPPDATA%\\board-ai (Windows) or $XDG_DATA_HOME/board-ai,
else ~/.local/share/board-ai; BOARD_DATA_DIR, BOARD_HISTORY_DB, BOARD_SOURCES... still win when set.
BOARD_NO_OPEN=1 (or --no-open) keeps the browser closed.
`;

/** True when this Node.js is at least NODE_MIN (node:sqlite and the fetch/stream APIs the server uses). */
export function nodeSupported(version = process.versions.node) {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major > NODE_MIN[0] || (major === NODE_MIN[0] && minor >= NODE_MIN[1]);
}

/**
 * The per-user data folder: one stable place whatever folder npx unpacked the package into (a
 * cache that npm may clear or replace on the next version).
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [platform]
 * @param {string} [home]
 */
export function userDataDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.BOARD_HOME) return path.resolve(env.BOARD_HOME);
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'board-ai');
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'board-ai');
}

/**
 * Data locations for the server and the CLI, filled in only where the user set nothing: a
 * variable already set always wins, so an existing setup keeps its folders.
 */
export function dataEnv(env, dir) {
  const files = {
    BOARD_DATA_DIR: path.join(dir, 'boards'),
    BOARD_HISTORY_DB: path.join(dir, 'history.sqlite'),
    BOARD_SOURCES: path.join(dir, 'sources.json'),
    BOARD_MIRROR: path.join(dir, 'mirror.json'),
    BOARD_WORKSPACES: path.join(dir, 'workspaces.json'),
  };
  return Object.fromEntries(Object.entries(files).filter(([key]) => !env[key]));
}

export function parseLauncherArgs(argv) {
  const [first, ...rest] = argv;
  if (first === undefined || first === 'start' || first.startsWith('--')) {
    const args = first === 'start' ? rest : argv;
    const out = { command: 'start', port: undefined, open: true };
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === '--no-open') out.open = false;
      else if (arg === '--port') out.port = args[++i];
      else if (arg.startsWith('--port=')) out.port = arg.slice('--port='.length);
      else if (arg === '--help' || arg === '-h') return { command: 'help' };
      else throw new Error(`Unknown option for start: ${arg}`);
    }
    if (out.port !== undefined && !/^\d+$/.test(out.port)) throw new Error(`--port takes a number (got "${out.port}")`);
    if (out.port !== undefined && (Number(out.port) < 1 || Number(out.port) > 65535)) throw new Error(`--port must be between 1 and 65535 (got ${out.port})`);
    return out;
  }
  if (first === 'help' || first === '-h') return { command: 'help' };
  if (first === 'data-dir') return { command: 'data-dir' };
  // "help-cli" shows the board CLI's own help, since "help" is the launcher's.
  return { command: 'cli', argv: first === 'help-cli' ? ['help', ...rest] : argv };
}

/** The command that opens a URL in the default browser, without a shell. */
export function openCommand(url, platform = process.platform) {
  // start's first quoted argument is the window title; the URL is ours (loopback + port), not user text.
  if (platform === 'win32') return ['cmd', ['/c', 'start', '""', url]];
  if (platform === 'darwin') return ['open', [url]];
  return ['xdg-open', [url]];
}

/**
 * Polls until the server answers (any HTTP status), up to timeoutMs; false if it never does.
 * @param {string} url
 * @param {{ fetch?: (url: string, init?: object) => Promise<unknown>, timeoutMs?: number, intervalMs?: number, sleep?: (ms: number) => Promise<unknown> }} [opts]
 */
export async function waitForServer(url, { fetch = globalThis.fetch, timeoutMs = 30_000, intervalMs = 250, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await fetch(url, { method: 'HEAD' });
      return true;
    } catch {
      if (Date.now() >= deadline) return false;
      await sleep(intervalMs);
    }
  }
}

/**
 * What answers on a board URL: 'board' (a board-ai: its web manifest names it), 'free' (connection
 * refused: nothing listens) or 'other' (anything else: another server, a non-HTTP service, no answer
 * in time). The manifest is a static route that every board-ai serves, dev or release.
 * @param {string} url the board's base URL, e.g. http://127.0.0.1:3333/
 * @param {{ fetch?: (url: string, init?: object) => Promise<any>, timeoutMs?: number }} [opts]
 * @returns {Promise<'board' | 'free' | 'other'>}
 */
export async function probeBoard(url, { fetch = globalThis.fetch, timeoutMs = 5_000 } = {}) {
  let response;
  try {
    response = await fetch(new URL('manifest.webmanifest', url).href, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
  } catch (error) {
    const code = error?.cause?.code ?? error?.code;
    return code === 'ECONNREFUSED' ? 'free' : 'other';
  }
  try {
    const body = await response.json();
    return response.ok && body?.name === BOARD_NAME ? 'board' : 'other';
  } catch {
    return 'other';
  }
}

/**
 * Polls probeBoard until a board-ai answers, up to timeoutMs; false if none does (still 'free' or
 * taken by something else).
 * @param {string} url
 * @param {{ fetch?: (url: string, init?: object) => Promise<any>, timeoutMs?: number, intervalMs?: number, sleep?: (ms: number) => Promise<unknown> }} [opts]
 */
export async function waitForBoard(url, { fetch = globalThis.fetch, timeoutMs = 30_000, intervalMs = 250, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await probeBoard(url, { fetch })) === 'board') return true;
    if (Date.now() >= deadline) return false;
    await sleep(intervalMs);
  }
}

/** True when a process with this id exists (EPERM: it exists but belongs to someone else). */
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * Takes the start lock of one port: a file holding the pid of the launch that is starting (then
 * running) the server, so two launches at the same moment start one server. A lock whose process
 * is gone is stale and taken over. held: false with owner when a live launch holds it.
 * @param {string} file
 * @param {{ pid?: number, alive?: (pid: number) => boolean }} [opts]
 * @returns {Promise<{ held: true, release: () => void } | { held: false, owner?: number }>}
 */
export async function acquireLock(file, { pid = process.pid, alive = pidAlive } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(file, String(pid), { flag: 'wx' });
      // Synchronous: it runs from process.on('exit'), where async work never finishes.
      return { held: true, release: () => { try { unlinkSync(file); } catch { /* already gone */ } } };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    const owner = Number((await readFile(file, 'utf8').catch(() => '')).trim());
    if (owner > 0 && owner !== pid && alive(owner)) return { held: false, owner };
    await rm(file, { force: true });
  }
  return { held: false };
}

/** True unless something already listens on host:port (only EADDRINUSE counts: the server reports other errors itself). */
export function portFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (error) => resolve(error?.code !== 'EADDRINUSE'));
    server.listen({ port: Number(port), host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/** The bilingual message for a port held by something that is not board-ai. */
export function portBusyMessage(port) {
  const next = Number(port) < 65535 ? Number(port) + 1 : Number(port) - 1;
  return (
    `Le port ${port} est déjà utilisé par un autre programme (pas board-ai). Choisissez-en un autre : board-ai --port ${next} (ou PORT=${next}).\n` +
    `Port ${port} is already in use by another program (not board-ai). Pick another one: board-ai --port ${next} (or PORT=${next}).\n`
  );
}

/**
 * Runs the launcher. deps: env (mutated: the server and the CLI read process.env), startServer
 * (imports server.js), runCli (board.mjs run), exec (execFile), fetch, out/err, platform, home,
 * onExit (registers the lock release), and for tests acquireLock / portFree.
 * Resolves the exit code; for start it resolves once the server is up (the server keeps running),
 * or at once when a board-ai already answers on the port (reused, not started twice).
 */
export async function launch(argv, deps) {
  const { env, out, err } = deps;
  let args;
  try {
    args = parseLauncherArgs(argv);
  } catch (error) {
    err(`${error.message}\n${LAUNCHER_USAGE}`);
    return 2;
  }
  if (args.command === 'help') {
    out(LAUNCHER_USAGE);
    return 0;
  }
  if (!nodeSupported(deps.nodeVersion)) {
    err(`board-ai needs Node.js ${NODE_MIN.join('.')} or newer (this is ${deps.nodeVersion ?? process.versions.node}).\n`);
    return 1;
  }
  const dir = userDataDir(env, deps.platform, deps.home);
  Object.assign(env, dataEnv(env, dir));
  if (args.command === 'data-dir') {
    out(`${dir}\n`);
    return 0;
  }
  if (args.command === 'cli') {
    // npm sets npm_command=exec for npx: the CLI then lives in npm's npx cache, so the hooks and
    // configs it writes must call npx back rather than a path npm may clear.
    if (env.npm_command === 'exec' && !env.BOARD_VIA_NPX) env.BOARD_VIA_NPX = '1';
    return deps.runCli(args.argv);
  }
  // The server has no login: it only ever listens on loopback, whatever HOSTNAME says.
  env.HOSTNAME = '127.0.0.1';
  env.PORT = args.port ?? env.PORT ?? String(DEFAULT_PORT);
  const port = env.PORT;
  const url = `http://127.0.0.1:${port}/`;
  const show = () => {
    if (!args.open || env.BOARD_NO_OPEN) return;
    const [cmd, cmdArgs] = openCommand(url, deps.platform);
    deps.exec(cmd, cmdArgs, (error) => error && err(`Ouvrez ${url} dans votre navigateur (${error.message}).\n`));
  };
  const reuse = () => {
    out(`Board AI est déjà lancé / is already running: ${url}\n`);
    show();
    return 0;
  };
  const wait = { fetch: deps.fetch, timeoutMs: deps.timeoutMs, sleep: deps.sleep };

  // One board per port: a second launch (a desktop shortcut clicked twice, a logon task, npx again)
  // reuses the running server instead of crashing on the busy port.
  let state = await probeBoard(url, { fetch: deps.fetch });
  // A dev server may take a while to compile the manifest route on first request: ask once more,
  // with more patience, before calling the port someone else's.
  if (state === 'other') state = await probeBoard(url, { fetch: deps.fetch, timeoutMs: 20_000 });
  if (state === 'board') return reuse();
  if (state === 'other') {
    err(portBusyMessage(port));
    return 1;
  }
  const lockFile = path.join(dir, `launcher-${port}.lock`);
  const lock = await (deps.acquireLock ?? acquireLock)(lockFile);
  if (!lock.held) {
    // Another launch is starting the server right now: wait for it rather than start a second one.
    if (await waitForBoard(url, wait)) return reuse();
    err(
      `Un autre lancement de board-ai (pid ${lock.owner ?? '?'}) n'a pas démarré le tableau sur ${url}. Supprimez ${lockFile} si aucun board-ai ne tourne.\n` +
        `Another board-ai launch (pid ${lock.owner ?? '?'}) did not bring the board up on ${url}. Delete ${lockFile} if no board-ai is running.\n`,
    );
    return 1;
  }
  // Last check before the server binds: something may have taken the port since the probe.
  if (!(await (deps.portFree ?? portFree)(port))) {
    lock.release();
    if ((await probeBoard(url, { fetch: deps.fetch })) === 'board') return reuse();
    err(portBusyMessage(port));
    return 1;
  }
  deps.onExit?.(lock.release);
  out(`Board AI: ${url}  (données : ${dir})\n`);
  await deps.startServer();
  if (!args.open || env.BOARD_NO_OPEN) return 0;
  if (await waitForServer(url, { fetch: deps.fetch, timeoutMs: deps.timeoutMs })) show();
  else err(`The server did not answer at ${url} yet; open it in your browser once it is up.\n`);
  return 0;
}

