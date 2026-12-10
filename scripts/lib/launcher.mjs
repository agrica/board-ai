/**
 * The board-ai launcher (npx <GitHub release URL of board-ai.tgz>), as functions the bin script wires to the real process (and the
 * tests to fakes). It starts the release server on loopback with the user's data in a stable
 * folder, or forwards any other command to the board CLI. Node only, no dependencies.
 */
import os from 'node:os';
import path from 'node:path';
import { RELEASE_URL } from './invocation.mjs';

export const NODE_MIN = [24, 0];
export const DEFAULT_PORT = 3333;

export const LAUNCHER_USAGE = `Usage: board-ai [start] [--port N] [--no-open]
       board-ai data-dir          Print the data folder in use
       board-ai <command> ...     Any board CLI command (board-ai help-cli lists them)

board-ai is run with npx from the GitHub release (nothing is published to npm):
  npx ${RELEASE_URL} [command]

start (the default) serves the board on http://127.0.0.1:<port> only and opens it in the browser.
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
 * Runs the launcher. deps: env (mutated: the server and the CLI read process.env), startServer
 * (imports server.js), runCli (board.mjs run), exec (execFile), fetch, out/err, platform, home.
 * Resolves the exit code; for start it resolves once the server is up (the server keeps running).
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
  const url = `http://127.0.0.1:${env.PORT}/`;
  out(`Board AI: ${url}  (données : ${dir})\n`);
  await deps.startServer();
  if (!args.open || env.BOARD_NO_OPEN) return 0;
  if (await waitForServer(url, { fetch: deps.fetch, timeoutMs: deps.timeoutMs })) {
    const [cmd, cmdArgs] = openCommand(url, deps.platform);
    deps.exec(cmd, cmdArgs, (error) => error && err(`Ouvrez ${url} dans votre navigateur (${error.message}).\n`));
  } else {
    err(`The server did not answer at ${url} yet; open it in your browser once it is up.\n`);
  }
  return 0;
}

