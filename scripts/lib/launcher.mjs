/**
 * The board-ai launcher (npx <GitHub release URL of board-ai.tgz>), as functions the bin script wires to the real process (and the
 * tests to fakes). It starts the release server on loopback with the user's data in a stable
 * folder, or forwards any other command to the board CLI. Node only, no dependencies.
 */
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { errorCause, errorCode, errorMessage, isObject } from './errors.mjs';
import { RELEASE_URL } from './invocation.mjs';

/**
 * Only what the launcher reads of a response: probeBoard checks ok and the JSON body itself, so a
 * fake (or a real fetch) may resolve anything.
 * @typedef {(url: string, init?: RequestInit) => Promise<unknown>} FetchLike
 */
/**
 * @typedef {{ command: 'start', port: string | undefined, open: boolean }
 *   | { command: 'help' } | { command: 'data-dir' } | { command: 'cli', argv: string[] }} LauncherArgs
 */
/**
 * What launch needs from the process (the bin script passes the real ones, the tests fakes).
 * @typedef {object} LaunchDeps
 * @property {Record<string, string | undefined>} env mutated: the server and the CLI read process.env
 * @property {(text: string) => unknown} out
 * @property {(text: string) => unknown} err
 * @property {(file: string, args: string[], callback: (error: Error | null) => void) => unknown} exec
 * @property {FetchLike} [fetch]
 * @property {() => Promise<unknown>} startServer
 * @property {(argv: string[]) => Promise<number>} runCli
 * @property {(release: () => void) => unknown} [onExit]
 * @property {string} [platform]
 * @property {string} [home]
 * @property {string} [nodeVersion]
 * @property {number} [timeoutMs]
 * @property {(ms: number) => Promise<unknown>} [sleep]
 * @property {(file: string, opts?: LockOptions) => Promise<LockResult>} [acquireLock]
 * @property {(port: string) => Promise<boolean>} [portFree]
 * @property {() => number} [now]
 */
/**
 * What a start lock holds: the launch that took it, when, for which port. Older launchers wrote
 * the bare pid (startedAt then comes from the file's modification time).
 * @typedef {{ pid: number, startedAt?: number, port?: number }} LockRecord
 */
/**
 * @typedef {{ pid?: number, port?: number, now?: () => number, alive?: (pid: number) => boolean, takeOver?: { pid: number, startedAt?: number } }} LockOptions
 * @typedef {{ held: true, release: () => void } | { held: false, owner?: number, startedAt?: number }} LockResult
 */

/** @type {[major: number, minor: number]} */
export const NODE_MIN = [24, 0];
export const DEFAULT_PORT = 3333;
/**
 * How long a start lock held by a live process counts as valid while its board does not answer
 * yet: a cold start of the release server takes a few seconds, never a minute. Past that, a lock
 * whose port does not answer as a board is abandoned (a server that stopped listening but whose
 * process lingers, or a pid that Windows gave to another program).
 */
export const LOCK_STARTUP_MS = 60_000;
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
 * @param {Record<string, string | undefined>} env
 * @param {string} dir
 * @returns {Record<string, string>}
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

/**
 * @param {string[]} argv
 * @returns {LauncherArgs}
 */
export function parseLauncherArgs(argv) {
  const [first, ...rest] = argv;
  if (first === undefined || first === 'start' || first.startsWith('--')) {
    const args = first === 'start' ? rest : argv;
    /** @type {LauncherArgs & { command: 'start' }} */
    const out = { command: 'start', port: undefined, open: true };
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? '';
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

/**
 * The command that opens a URL in the default browser, without a shell.
 * @param {string} url
 * @param {string} [platform]
 * @returns {[file: string, args: string[]]}
 */
export function openCommand(url, platform = process.platform) {
  // start's first quoted argument is the window title; the URL is ours (loopback + port), not user text.
  if (platform === 'win32') return ['cmd', ['/c', 'start', '""', url]];
  if (platform === 'darwin') return ['open', [url]];
  return ['xdg-open', [url]];
}

/**
 * Polls until the server answers (any HTTP status), up to timeoutMs; false if it never does.
 * @param {string} url
 * @param {{ fetch?: FetchLike, timeoutMs?: number, intervalMs?: number, sleep?: (ms: number) => Promise<unknown> }} [opts]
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
 * @param {{ fetch?: FetchLike, timeoutMs?: number }} [opts]
 * @returns {Promise<'board' | 'free' | 'other'>}
 */
export async function probeBoard(url, { fetch = globalThis.fetch, timeoutMs = 5_000 } = {}) {
  let response;
  try {
    response = await fetch(new URL('manifest.webmanifest', url).href, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
  } catch (error) {
    const code = errorCode(errorCause(error)) ?? errorCode(error);
    return code === 'ECONNREFUSED' ? 'free' : 'other';
  }
  try {
    if (!isObject(response) || typeof response.json !== 'function') return 'other';
    /** @type {unknown} */
    const body = await response.json();
    return response.ok === true && isObject(body) && body.name === BOARD_NAME ? 'board' : 'other';
  } catch {
    return 'other';
  }
}

/**
 * Polls probeBoard until a board-ai answers, up to timeoutMs; false if none does (still 'free' or
 * taken by something else).
 * @param {string} url
 * @param {{ fetch?: FetchLike, timeoutMs?: number, intervalMs?: number, sleep?: (ms: number) => Promise<unknown> }} [opts]
 */
export async function waitForBoard(url, { fetch = globalThis.fetch, timeoutMs = 30_000, intervalMs = 250, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await probeBoard(url, { fetch })) === 'board') return true;
    if (Date.now() >= deadline) return false;
    await sleep(intervalMs);
  }
}

/**
 * True when a process with this id exists (EPERM: it exists but belongs to someone else).
 * @param {number} pid
 */
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === 'EPERM';
  }
}

/**
 * Reads a start lock: JSON {pid, startedAt, port}, or the bare pid older launchers wrote.
 * @param {string} text
 * @returns {LockRecord | null}
 */
export function parseLock(text) {
  const trimmed = text.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) > 0 ? { pid: Number(trimmed) } : null;
  try {
    /** @type {unknown} */
    const data = JSON.parse(trimmed);
    if (!isObject(data) || !Number.isInteger(data.pid) || Number(data.pid) <= 0) return null;
    /** @type {LockRecord} */
    const record = { pid: Number(data.pid) };
    if (typeof data.startedAt === 'number' && Number.isFinite(data.startedAt)) record.startedAt = data.startedAt;
    if (typeof data.port === 'number') record.port = data.port;
    return record;
  } catch {
    return null;
  }
}

/**
 * Takes the start lock of one port: a file holding {pid, startedAt, port} of the launch that is
 * starting (then running) the server, so two launches at the same moment start one server. A
 * lock whose process is gone (or unreadable) is stale and taken over at once. held: false with
 * the owner's pid and start time when a live launch holds it: the caller decides whether that
 * lock is still valid (see launch) and may take it over by passing takeOver, which removes the
 * lock only if it still holds that same owner (another launch may have taken it over meanwhile).
 * @param {string} file
 * @param {LockOptions} [opts]
 * @returns {Promise<LockResult>}
 */
export async function acquireLock(file, { pid = process.pid, port, now = Date.now, alive = pidAlive, takeOver } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    /** @type {LockRecord} */
    const record = { pid, startedAt: now() };
    if (port !== undefined) record.port = port;
    const content = JSON.stringify(record);
    try {
      await writeFile(file, content, { flag: 'wx' });
      // Synchronous: it also runs from process.on('exit'), where async work never finishes. Only
      // our own lock is removed: a launch that took it over (this one looked abandoned) keeps its.
      return {
        held: true,
        release: () => {
          try {
            if (readFileSync(file, 'utf8') === content) unlinkSync(file);
          } catch {
            /* already gone */
          }
        },
      };
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
    const owner = parseLock(await readFile(file, 'utf8').catch(() => ''));
    if (owner && owner.startedAt === undefined) {
      const info = await stat(file).catch(() => undefined);
      if (info) owner.startedAt = info.mtimeMs;
    }
    const mine = owner?.pid === pid;
    const given = owner && takeOver && owner.pid === takeOver.pid && owner.startedAt === takeOver.startedAt;
    if (owner && !mine && !given && alive(owner.pid)) {
      /** @type {LockResult} */
      const held = { held: false, owner: owner.pid };
      if (owner.startedAt !== undefined) held.startedAt = owner.startedAt;
      return held;
    }
    await rm(file, { force: true });
  }
  return { held: false };
}

/**
 * True unless something already listens on host:port (only EADDRINUSE counts: the server reports other errors itself).
 * @param {string | number} port
 * @param {string} [host]
 * @returns {Promise<boolean>}
 */
export function portFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (error) => resolve(errorCode(error) !== 'EADDRINUSE'));
    server.listen({ port: Number(port), host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/**
 * The bilingual message for a port held by something that is not board-ai.
 * @param {string | number} port
 */
export function portBusyMessage(port) {
  const next = Number(port) < 65535 ? Number(port) + 1 : Number(port) - 1;
  return (
    `Le port ${port} est déjà utilisé par un autre programme (pas board-ai). Choisissez-en un autre : board-ai --port ${next} (ou PORT=${next}).\n` +
    `Port ${port} is already in use by another program (not board-ai). Pick another one: board-ai --port ${next} (or PORT=${next}).\n`
  );
}

/**
 * The bilingual message for a launch that cannot take over a stuck board-ai: how to stop its
 * process (ready to copy, per system) and where its lock is.
 * @param {number | undefined} pid
 * @param {string} url
 * @param {string} lockFile
 */
export function stuckMessage(pid, url, lockFile) {
  const id = pid ?? '<pid>';
  return (
    `Un autre board-ai (pid ${pid ?? '?'}) bloque ${url} sans y répondre. Arrêtez-le, puis relancez board-ai :\n` +
    `Another board-ai (pid ${pid ?? '?'}) holds ${url} without answering. Stop it, then run board-ai again:\n` +
    `  Windows (PowerShell) : Stop-Process -Id ${id} -Force\n` +
    `  Windows (cmd)        : taskkill /PID ${id} /F\n` +
    `  macOS / Linux        : kill ${id}\n` +
    `Verrou / lock: ${lockFile} (à supprimer si aucun board-ai ne tourne / delete it if no board-ai is running)\n`
  );
}

/**
 * Runs the launcher. deps: env (mutated: the server and the CLI read process.env), startServer
 * (imports server.js), runCli (board.mjs run), exec (execFile), fetch, out/err, platform, home,
 * onExit (registers the lock release), and for tests acquireLock / portFree.
 * Resolves the exit code; for start it resolves once the server is up (the server keeps running),
 * or at once when a board-ai already answers on the port (reused, not started twice).
 * @param {string[]} argv
 * @param {LaunchDeps} deps
 * @returns {Promise<number>}
 */
export async function launch(argv, deps) {
  const { env, out, err } = deps;
  /** @type {LauncherArgs} */
  let parsed;
  try {
    parsed = parseLauncherArgs(argv);
  } catch (error) {
    err(`${errorMessage(error)}\n${LAUNCHER_USAGE}`);
    return 2;
  }
  const args = parsed;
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
  const acquire = deps.acquireLock ?? acquireLock;
  let lock = await acquire(lockFile, { port: Number(port) });
  /** The pid of a live launch whose lock this one took over, if any. */
  let tookOver;
  if (!lock.held) {
    // A lock is valid while its process lives and either it started moments ago (its server is
    // coming up) or its board answers. Otherwise it is abandoned: a board-ai that stopped listening
    // but lingers (a half-done Ctrl+C), or a pid Windows reused for another program.
    const owner = lock.owner;
    const age = (deps.now ?? Date.now)() - (lock.startedAt ?? Number.NEGATIVE_INFINITY);
    const young = age < LOCK_STARTUP_MS;
    // Another launch is starting the server right now: wait for it rather than start a second one.
    if (young ? await waitForBoard(url, wait) : (await probeBoard(url, { fetch: deps.fetch })) === 'board') return reuse();
    err(
      `Attention : le verrou ${lockFile} du processus ${owner ?? '?'} est abandonné (aucun tableau ne répond sur ${url}) ; il est repris.\n` +
        `Warning: taking over the abandoned lock ${lockFile} of process ${owner ?? '?'} (no board answers on ${url}).\n`,
    );
    tookOver = owner;
    lock = await acquire(lockFile, { port: Number(port), takeOver: owner === undefined ? undefined : { pid: owner, startedAt: lock.startedAt } });
    if (!lock.held) {
      // Another launch took it over first: it is starting the server.
      if (await waitForBoard(url, wait)) return reuse();
      err(stuckMessage(lock.owner, url, lockFile));
      return 1;
    }
  }
  // Last check before the server binds: something may have taken the port since the probe.
  if (!(await (deps.portFree ?? portFree)(port))) {
    lock.release();
    if ((await probeBoard(url, { fetch: deps.fetch })) === 'board') return reuse();
    // The process whose lock was taken over still holds the port without serving the board.
    err(tookOver === undefined ? portBusyMessage(port) : stuckMessage(tookOver, url, lockFile));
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

