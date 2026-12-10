/**
 * board setup: registers the board's MCP endpoint in Claude Code (claude mcp add, user scope) and,
 * with --desktop, in Claude Desktop's claude_desktop_config.json. Desktop starts its servers as
 * local commands (stdio), so it gets "board mcp-bridge", which relays to the HTTP endpoint.
 *
 * Nothing goes through a shell: the claude CLI runs with execFile and fixed arguments. An existing
 * entry is never replaced without --force, and the Desktop config is backed up, then written
 * atomically, and left alone when it is not valid JSON.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hookConfigIssues } from './claude-hook.mjs';
import { errorCode, errorMessage, isObject } from './errors.mjs';
import { cliPrefix, missingFiles } from './invocation.mjs';

/** @import { Env } from './types.d.mts' */
/** @typedef {{ code: number, stdout: string, stderr: string, missing: boolean }} ClaudeResult */
/** @typedef {Record<PropertyKey, unknown>} JsonObject */

export const SERVER_NAME = 'board';

/**
 * The claude executable to start without a shell. On Windows an npm install only puts a claude.cmd
 * shim on the PATH, which execFile cannot run; the shim launches a claude.exe from the package, so
 * that file is used directly.
 * @param {{ env?: Record<string, string | undefined>, platform?: string, exists?: (file: string) => boolean }} [options]
 */
export function resolveClaude({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  if (platform !== 'win32') return 'claude';
  const dirs = (env.PATH ?? env.Path ?? '').split(';').filter(Boolean);
  for (const dir of dirs) if (exists(path.win32.join(dir, 'claude.exe'))) return path.win32.join(dir, 'claude.exe');
  for (const dir of dirs) {
    const exe = path.win32.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    if (exists(path.win32.join(dir, 'claude.cmd')) && exists(exe)) return exe;
  }
  return 'claude';
}

/**
 * Runs the claude CLI. cwd is the home folder so a project's .mcp.json does not answer for the user scope.
 * @param {string[]} args
 * @param {{ exec?: (file: string, args: string[], options: object, callback: (error: unknown, stdout?: string, stderr?: string) => void) => unknown, cwd?: string, command?: string }} [options]
 * @returns {Promise<ClaudeResult>}
 */
export function runClaude(args, { exec = execFile, cwd = os.homedir(), command = resolveClaude() } = {}) {
  return new Promise((resolve) => {
    exec(command, args, { cwd, windowsHide: true, timeout: 30_000 }, (error, stdout = '', stderr = '') => {
      const code = isObject(error) ? error.code : undefined;
      resolve({ code: error ? (typeof code === 'number' ? code : -1) : 0, stdout: String(stdout), stderr: String(stderr), missing: code === 'ENOENT' || code === 'EINVAL' });
    });
  });
}

/**
 * The URL "claude mcp get" reports for a server, if any.
 * @param {string} output
 */
export function registeredUrl(output) {
  return /^\s*URL:\s*(\S+)/im.exec(output)?.[1];
}

/** @param {{ env?: Record<string, string | undefined>, platform?: string, home?: string }} [options] */
export function desktopConfigPath({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude', 'claude_desktop_config.json');
}

/**
 * Desktop starts "node board.mjs mcp-bridge", or, when the CLI runs from npm's npx cache (which npm
 * may clear), "npx --yes <release URL> mcp-bridge". Desktop resolves the bare npx on its own PATH.
 * @param {{ node: string, cli: string, url: string, env?: Env }} options
 */
export function desktopEntry({ node, cli, url, env = {} }) {
  const [command, ...args] = cliPrefix({ node, cli, env, npx: 'npx' });
  return { command, args: [...args, 'mcp-bridge', '--url', url] };
}

/**
 * The --url an entry relays to, when it is a board bridge.
 * @param {unknown} entry
 * @returns {unknown}
 */
export function bridgeUrl(entry) {
  const args = isObject(entry) && Array.isArray(entry.args) ? entry.args : [];
  const i = args.indexOf('--url');
  return args.includes('mcp-bridge') && i >= 0 ? args[i + 1] : undefined;
}

/**
 * @param {string} file
 * @returns {Promise<{ config: JsonObject, servers: JsonObject, existed: boolean }>}
 */
async function readDesktop(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { config: {}, servers: {}, existed: false };
    throw error;
  }
  /** @type {unknown} */
  let config;
  try {
    config = text.trim() ? JSON.parse(text) : {};
  } catch (error) {
    throw new Error(`${file} is not valid JSON (${errorMessage(error)}); fix it by hand first, it was left untouched.`, { cause: error });
  }
  if (!isObject(config) || Array.isArray(config)) throw new Error(`${file} does not hold a JSON object; it was left untouched.`);
  const servers = config.mcpServers;
  if (servers !== undefined && (!isObject(servers) || Array.isArray(servers))) {
    throw new Error(`${file}: "mcpServers" is not an object; it was left untouched.`);
  }
  return { config, servers: servers ?? {}, existed: true };
}

/**
 * Backup copy, then write to a temporary file in the same folder and rename: a crash never leaves
 * half a config. The config often holds other servers' API keys in their env blocks, so the new
 * file and the .bak keep the original's permissions (owner-only for a new file) instead of the
 * default 0644 a fresh file would get.
 */
/**
 * @param {string} file
 * @param {JsonObject} config
 * @param {boolean} existed
 */
async function writeDesktop(file, config, existed) {
  await mkdir(path.dirname(file), { recursive: true });
  const mode = existed ? (await stat(file)).mode & 0o777 : 0o600;
  if (existed) {
    await copyFile(file, `${file}.bak`);
    await chmod(`${file}.bak`, mode);
  }
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode });
  // writeFile's mode only applies to a new file and goes through the umask: set it exactly.
  await chmod(tmp, mode);
  await rename(tmp, file);
}

/**
 * @param {unknown} a
 * @param {unknown} b
 */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The Claude Code settings files that may hold a claude-hook entry: user, then project and local.
 * @param {{ home?: string, cwd?: string }} [options]
 */
export function claudeSettingsPaths({ home = os.homedir(), cwd = process.cwd() } = {}) {
  return [path.join(home, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.json'), path.join(cwd, '.claude', 'settings.local.json')];
}

/**
 * setup --check: report lines for the claude-hook entries of these settings files. A file that is
 * missing, unreadable or not JSON is skipped: the hook is optional and this check only looks for
 * an outdated entry (synchronous, or TodoWrite only).
 * @param {Iterable<string>} files
 */
export async function checkClaudeHook(files) {
  /** @type {string[]} */
  const lines = [];
  let ok = true;
  for (const file of new Set(files)) {
    /** @type {unknown} */
    let settings;
    try {
      settings = JSON.parse(await readFile(file, 'utf8'));
    } catch {
      continue;
    }
    const issues = hookConfigIssues(settings);
    if (issues === undefined) continue;
    if (!issues.length) lines.push(`Claude Code hook: up to date in ${file}`);
    else {
      ok = false;
      lines.push(`Claude Code hook: old claude-hook config in ${file} (${issues.join('; ')}); replace its entries with the output of: board claude-hook --print-config`);
    }
  }
  return { ok, lines };
}

/**
 * One setup action on both targets. Returns report lines and whether everything succeeded.
 * action: 'add' | 'check' | 'remove'.
 * @param {{ action: 'add' | 'check' | 'remove', url: string, desktop?: boolean, force?: boolean, dryRun?: boolean, node: string, cli: string, env?: Env, exists?: (file: string) => boolean, claude?: (args: string[]) => Promise<ClaudeResult>, ping: () => Promise<unknown>, desktopFile?: string, claudeSettingsFiles?: string[] }} options
 * @returns {Promise<{ ok: boolean, lines: string[] }>}
 */
export async function setup({ action, url, desktop, force = false, dryRun = false, node, cli, env = {}, exists = existsSync, claude = runClaude, ping, desktopFile = desktopConfigPath(), claudeSettingsFiles = [] }) {
  /** @type {string[]} */
  const lines = [];
  let ok = true;
  /** @param {string} line */
  const say = (line) => lines.push(line);
  /** @param {string} line */
  const failed = (line) => {
    ok = false;
    lines.push(line);
  };
  const addArgs = ['mcp', 'add', '--transport', 'http', '--scope', 'user', SERVER_NAME, url];
  const removeArgs = ['mcp', 'remove', SERVER_NAME, '--scope', 'user'];

  if (action === 'check') {
    try {
      await ping();
      say(`Server: answers at ${url}`);
    } catch (error) {
      failed(`Server: no answer at ${url} (${errorMessage(error)})`);
    }
  }

  // ---- Claude Code ----
  const current = await claude(['mcp', 'get', SERVER_NAME]);
  if (current.missing) {
    const manual = `claude ${addArgs.join(' ')}`;
    if (action === 'add' && dryRun) say(`Claude Code: would run: ${manual}`);
    else if (desktop && action !== 'check') say(`Claude Code: the claude command was not found; skipped (to register later: ${manual}).`);
    else failed(`Claude Code: the claude command was not found. Install Claude Code, or run yourself: ${manual}`);
  } else {
    const existing = current.code === 0 ? (registeredUrl(current.stdout) ?? '(unknown URL)') : undefined;
    if (action === 'check') {
      if (existing === undefined) failed('Claude Code: "board" is not registered (run: board setup).');
      else if (existing !== url) failed(`Claude Code: "board" points to ${existing}, not ${url} (run: board setup --force).`);
      else say(`Claude Code: registered, ${url}`);
      const hook = await checkClaudeHook(claudeSettingsFiles);
      for (const line of hook.lines) (hook.ok ? say : failed)(line);
    } else if (action === 'add') {
      if (existing === url) say(`Claude Code: already registered at ${url}`);
      else if (existing !== undefined && !force) failed(`Claude Code: "board" is already registered with ${existing}; pass --force to replace it.`);
      else if (dryRun) say(`Claude Code: would run: ${existing !== undefined ? `claude ${removeArgs.join(' ')} && ` : ''}claude ${addArgs.join(' ')}`);
      else {
        if (existing !== undefined) await claude(removeArgs);
        const added = await claude(addArgs);
        if (added.code === 0) say(`Claude Code: registered "board" at ${url} (user scope)`);
        else failed(`Claude Code: claude mcp add failed: ${(added.stderr || added.stdout).trim()}`);
      }
    } else if (existing === undefined) say('Claude Code: "board" is not registered, nothing to remove');
    else if (existing !== url && !force) failed(`Claude Code: "board" points to ${existing}, not this board; pass --force to remove it anyway.`);
    else if (dryRun) say(`Claude Code: would run: claude ${removeArgs.join(' ')}`);
    else {
      const removed = await claude(removeArgs);
      if (removed.code === 0) say('Claude Code: "board" removed');
      else failed(`Claude Code: claude mcp remove failed: ${(removed.stderr || removed.stdout).trim()}`);
    }
  }

  // ---- Claude Desktop ----
  if (desktop) {
    try {
      const { config, servers, existed } = await readDesktop(desktopFile);
      const entry = servers[SERVER_NAME];
      const wanted = desktopEntry({ node, cli, url, env });
      const gone = isObject(entry) ? missingFiles([String(entry.command ?? ''), ...(Array.isArray(entry.args) ? entry.args.map(String) : [])], exists) : [];
      if (action === 'check') {
        if (!entry) failed(`Claude Desktop: "board" is not in ${desktopFile} (run: board setup --desktop).`);
        else if (bridgeUrl(entry) !== url) failed(`Claude Desktop: "board" does not relay to ${url} (run: board setup --desktop --force).`);
        else if (gone.length) failed(`Claude Desktop: "board" runs ${gone.join(' and ')}, which no longer exists (run: board setup --desktop --force).`);
        else say(`Claude Desktop: registered in ${desktopFile}`);
      } else if (action === 'add') {
        if (entry && same(entry, wanted)) say(`Claude Desktop: already registered in ${desktopFile}`);
        else if (entry && !force) failed(`Claude Desktop: ${desktopFile} already has a "board" server; pass --force to replace it.`);
        else if (dryRun) say(`Claude Desktop: would write to ${desktopFile}: "board": ${JSON.stringify(wanted)}`);
        else {
          await writeDesktop(desktopFile, { ...config, mcpServers: { ...servers, [SERVER_NAME]: wanted } }, existed);
          say(`Claude Desktop: registered in ${desktopFile}${existed ? ' (previous file kept as .bak)' : ''}; restart Claude Desktop to load it.`);
        }
      } else if (!entry) say('Claude Desktop: "board" is not registered, nothing to remove');
      else if (bridgeUrl(entry) === undefined && !force) failed(`Claude Desktop: the "board" server in ${desktopFile} was not added by board setup; pass --force to remove it anyway.`);
      else if (dryRun) say(`Claude Desktop: would remove "board" from ${desktopFile}`);
      else {
        const { [SERVER_NAME]: _removed, ...rest } = servers;
        await writeDesktop(desktopFile, { ...config, mcpServers: rest }, existed);
        say(`Claude Desktop: "board" removed from ${desktopFile} (previous file kept as .bak)`);
      }
    } catch (error) {
      failed(`Claude Desktop: ${errorMessage(error)}`);
    }
  }
  return { ok, lines };
}
