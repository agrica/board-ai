/**
 * How hooks and configs written by the CLI call it back later. From a repo checkout or an unpacked
 * release folder, the absolute paths of node and board.mjs stay valid. Run through npx, board.mjs
 * sits in npm's npx cache (a folder named _npx), which npm clears or replaces on the next version:
 * a hook pointing there would fail silently forever, so it calls npx with the release URL instead.
 * Node only, no dependencies.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

/** The package npx runs (GitHub releases only, nothing is published to npm). */
export const RELEASE_URL = 'https://github.com/agrica/board-ai/releases/latest/download/board-ai.tgz';

/**
 * True when the CLI runs from npm's npx cache: a path segment "_npx", or BOARD_VIA_NPX=1 (set by
 * the npx launcher when npm started it).
 * @param {string} cli
 * @param {Record<string, string | undefined>} [env]
 */
export function viaNpx(cli, env = {}) {
  if (env.BOARD_VIA_NPX === '1') return true;
  return String(cli).split(/[\\/]/).some((part) => part.toLowerCase() === '_npx');
}

/**
 * The npx next to this node (GUI git clients often run hooks without the user's PATH), else the
 * bare command. On Windows Node ships an "npx" sh script beside npx.cmd, which sh hooks can run.
 * @param {string} node
 * @param {(file: string) => boolean} [exists]
 */
export function npxPath(node, exists = existsSync) {
  const sibling = path.join(path.dirname(node), 'npx');
  return path.isAbsolute(node) && exists(sibling) ? sibling : 'npx';
}

/**
 * The release URL to call back: BOARD_RELEASE_URL pins a version (…/download/vX.Y.Z/board-ai.tgz).
 * @param {Record<string, string | undefined>} [env]
 */
export const releaseUrl = (env = {}) => env.BOARD_RELEASE_URL || RELEASE_URL;

/**
 * The words that start the CLI in a hook: [node, cli] normally, [npx, "--yes", url] from the npx cache.
 * @param {{ node: string, cli: string, env?: Record<string, string | undefined>, npx?: string }} options
 */
export function cliPrefix({ node, cli, env = {}, npx }) {
  return viaNpx(cli, env) ? [npx ?? npxPath(node), '--yes', releaseUrl(env)] : [node, cli];
}

/**
 * True for a command that is npx itself (a stable command, no file of ours to check).
 * @param {string | undefined} command
 */
export const isNpx = (command) => /^npx(\.cmd)?$/i.test(path.basename(String(command).replaceAll('\\', '/')));

/**
 * Splits a command line written with sh-style single quotes (as the hook block writes it).
 * @param {string} line
 * @returns {string[]}
 */
export function shellWords(line) {
  return (String(line).match(/(?:'[^']*'|\\'|[^\s'\\]+)+/g) ?? []).map((word) => word.replace(/'([^']*)'|\\'/g, (_match, /** @type {string | undefined} */ inner) => inner ?? "'"));
}

/**
 * The files of ours a command line needs, missing ones only: none for npx, else the node binary
 * and the CLI script (the first two words).
 * @param {string[]} words
 * @param {(file: string) => boolean} [exists]
 */
export function missingFiles(words, exists = existsSync) {
  if (!words.length || isNpx(words[0])) return [];
  return words.slice(0, 2).filter((file) => path.isAbsolute(file) && !exists(file));
}
