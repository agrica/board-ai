/**
 * Clean shutdown of the board-ai server process (bin/board-ai.mjs imports the Next standalone
 * server.js into its own process). Next's own SIGINT/SIGTERM handler calls server.close() and
 * waits for every connection to end before it exits; open Server-Sent Events streams (a board
 * page, an MCP client listening on /api/mcp) never end, so the server stopped listening while the
 * process lived on, still holding its start lock. Here the launcher handles the signals instead
 * (it sets NEXT_MANUAL_SIG_HANDLE): stop listening, drop the remaining connections, run the
 * app's cleanup hooks (src/lib/shutdown.ts: history database, sources runner, LAN mirror), release
 * the lock and exit, with a guard timer that forces the exit. Node only, no dependencies.
 */
import http from 'node:http';
import { errorMessage } from './errors.mjs';

/**
 * Where the app registers its cleanup hooks (globalThis, shared with the server bundle): a Map
 * from a name to a function, so a dev reload replaces a hook instead of adding it twice.
 */
export const SHUTDOWN_HOOKS = Symbol.for('board-ai.shutdown');
/** The IPC message that asks for a clean shutdown (a parent Node process, e.g. the smoke test: Windows has no SIGINT to send). */
export const SHUTDOWN_MESSAGE = 'board-ai:shutdown';
/** Console close is SIGHUP on Windows too (Windows ends the process about 10 s later); SIGBREAK is Ctrl+Break. */
export const SHUTDOWN_SIGNALS = /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']);
/** Past this, the exit is forced whatever is still pending. */
export const GUARD_MS = 5_000;
/** How long requests in flight may finish before every connection is dropped. */
export const DRAIN_MS = 1_000;

/** @type {Record<string, number>} */
const EXIT_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, SIGBREAK: 149 };

/**
 * @typedef {Map<string, () => unknown>} HookMap
 */

/**
 * The app's cleanup hooks.
 * @param {object} [target]
 * @returns {HookMap}
 */
export function shutdownHooks(target = globalThis) {
  const g = /** @type {Record<symbol, HookMap | undefined>} */ (target);
  return (g[SHUTDOWN_HOOKS] ??= new Map());
}

/**
 * The part of process this module uses (the tests pass a fake).
 * @typedef {object} ProcessLike
 * @property {(event: string, listener: (...args: any[]) => void) => unknown} on
 * @property {string} platform
 * @property {((message: unknown) => unknown) | undefined} [send]
 * @property {{ unref(): unknown } | undefined} [channel]
 */

/**
 * @typedef {object} ShutdownOptions
 * @property {number} port the board server's port: the one HTTP server whose close releases the lock
 * @property {() => void} release releases the start lock (idempotent)
 * @property {(code: number) => unknown} [exit]
 * @property {(text: string) => unknown} [log]
 * @property {ProcessLike} [proc]
 * @property {{ createServer: typeof http.createServer }} [httpModule]
 * @property {object} [hooksTarget]
 * @property {number} [guardMs]
 * @property {number} [drainMs]
 */

/**
 * Takes over the server's shutdown: call it before server.js is imported. It spots the board's
 * HTTP server when it starts listening on port (releasing the lock as soon as that server closes),
 * and shuts down on SIGINT, SIGTERM, SIGHUP, SIGBREAK (Windows) or the IPC message SHUTDOWN_MESSAGE.
 * A second signal during the shutdown exits at once.
 * @param {ShutdownOptions} opts
 * @returns {{ shutdown: (reason: string) => Promise<void>, server: () => http.Server | undefined }}
 */
export function installShutdown({
  port,
  release,
  exit = (code) => process.exit(code),
  log = (text) => process.stderr.write(text),
  proc = process,
  httpModule = http,
  hooksTarget = globalThis,
  guardMs = GUARD_MS,
  drainMs = DRAIN_MS,
}) {
  /** @type {http.Server | undefined} */
  let server;
  /** @type {Promise<void> | undefined} */
  let running;
  /** @type {number} */
  let exitCode = 0;

  // Next creates its server with http.createServer (next/dist/server/lib/start-server.js) and keeps
  // it to itself: wrap the factory to see it. The LAN mirror's server (another port) is left alone.
  const create = httpModule.createServer;
  httpModule.createServer = /** @type {typeof http.createServer} */ (
    function (/** @type {any[]} */ ...args) {
      const created = /** @type {http.Server} */ (Reflect.apply(create, httpModule, args));
      created.on('listening', () => {
        const address = created.address();
        if (server || typeof address !== 'object' || address?.port !== port) return;
        server = created;
        created.once('close', release);
      });
      return created;
    }
  );

  /**
   * @param {string} reason a signal name, or 'ipc'
   */
  function shutdown(reason) {
    if (running) {
      // Ctrl+C pressed again: no more waiting.
      log(`board-ai: ${reason} again, exiting now.\n`);
      release();
      exit(exitCode);
      return running;
    }
    exitCode = EXIT_CODES[reason] ?? 0;
    log(`board-ai: arrêt / shutting down (${reason})…\n`);
    const guard = setTimeout(() => {
      log(`board-ai: shutdown took more than ${guardMs} ms, exiting anyway.\n`);
      release();
      exit(exitCode);
    }, guardMs);
    guard.unref();
    running = (async () => {
      await closeServer(server, drainMs);
      release();
      const hooks = [...shutdownHooks(hooksTarget)];
      const results = await Promise.allSettled(hooks.map(async ([, hook]) => hook()));
      results.forEach((result, i) => {
        if (result.status === 'rejected') log(`board-ai: cleanup "${hooks[i]?.[0]}" failed: ${errorMessage(result.reason)}\n`);
      });
      clearTimeout(guard);
      exit(exitCode);
    })();
    return running;
  }

  for (const signal of SHUTDOWN_SIGNALS) {
    if (signal === 'SIGBREAK' && proc.platform !== 'win32') continue;
    proc.on(signal, () => void shutdown(signal));
  }
  if (typeof proc.send === 'function' && proc.channel) {
    proc.on('message', (message) => {
      if (message === SHUTDOWN_MESSAGE) void shutdown('ipc');
    });
    // The IPC channel alone must not keep the process alive.
    proc.channel.unref();
  }
  return { shutdown, server: () => server };
}

/**
 * Stops listening, lets requests in flight finish for drainMs, then drops every connection left
 * (SSE streams, MCP long-polls and keep-alive sockets never end by themselves).
 * @param {http.Server | undefined} server
 * @param {number} drainMs
 * @returns {Promise<void>}
 */
export async function closeServer(server, drainMs) {
  if (!server?.listening) return;
  const closed = new Promise((resolve) => server.close(() => resolve(undefined)));
  server.closeIdleConnections();
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const drained = new Promise((resolve) => (timer = setTimeout(resolve, drainMs)));
  await Promise.race([closed, drained]);
  clearTimeout(timer);
  server.closeAllConnections();
  await closed;
}
