#!/usr/bin/env node
/**
 * board-ai: starts the board from the board-ai.tgz package of a GitHub release (run with npx) (see lib/launcher.mjs). In the release
 * folder this file sits in bin/, next to server.js, board.mjs and lib/ one level up.
 */
import { execFile } from 'node:child_process';
import { launch } from '../lib/launcher.mjs';
import { installShutdown } from '../lib/shutdown.mjs';

/** Releases the start lock (data folder, launcher-<port>.lock) once the launch holds it. */
let releaseLock = () => {};

const code = await launch(process.argv.slice(2), {
  env: process.env,
  out: (/** @type {string} */ text) => process.stdout.write(text),
  err: (/** @type {string} */ text) => process.stderr.write(text),
  exec: execFile,
  fetch: globalThis.fetch,
  // The lock goes with the server: released when it stops listening, on shutdown, and at exit.
  onExit: (/** @type {() => void} */ release) => {
    releaseLock = release;
    process.on('exit', release);
  },
  // Imported only when needed: "board-ai backup" must not need (or start) the server bundle.
  startServer: () => {
    // Next's own signal handler waits for every connection, SSE streams included, before it exits:
    // lib/shutdown.mjs handles Ctrl+C, console close and SIGTERM instead.
    process.env.NEXT_MANUAL_SIG_HANDLE = 'true';
    installShutdown({ port: Number(process.env.PORT), release: () => releaseLock() });
    return import(new URL('../server.js', import.meta.url).href);
  },
  runCli: async (/** @type {string[]} */ argv) => (await import('../board.mjs')).run(argv),
});
process.exitCode = code;
