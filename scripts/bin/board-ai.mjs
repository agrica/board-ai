#!/usr/bin/env node
/**
 * board-ai: starts the board from the board-ai.tgz package of a GitHub release (run with npx) (see lib/launcher.mjs). In the release
 * folder this file sits in bin/, next to server.js, board.mjs and lib/ one level up.
 */
import { execFile } from 'node:child_process';
import { launch } from '../lib/launcher.mjs';

const code = await launch(process.argv.slice(2), {
  env: process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  exec: execFile,
  fetch: globalThis.fetch,
  // The start lock (data folder, launcher-<port>.lock) goes with the server process.
  onExit: (release) => process.on('exit', release),
  // Imported only when needed: "board-ai backup" must not need (or start) the server bundle.
  startServer: () => import(new URL('../server.js', import.meta.url).href),
  runCli: async (argv) => (await import('../board.mjs')).run(argv),
});
process.exitCode = code;
