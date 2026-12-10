#!/usr/bin/env node
/**
 * board: command-line access to a running board-ai server, for scripts and git hooks.
 *
 * It speaks MCP (JSON-RPC over Streamable HTTP) to /api/mcp, so it goes through the same tools,
 * validation and live updates as an agent. No dependencies: Node >= 22 only.
 */
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { chmod, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupName, createBackup, dataPaths, loadBoardSchema, restoreBackup } from './lib/backup.mjs';
import { runBridge } from './lib/bridge.mjs';
import { claudeHook, DEFAULT_BOARD as HOOK_BOARD, HOOK_TIMEOUT_MS, hookSettings } from './lib/claude-hook.mjs';
import { cliPrefix, missingFiles, shellWords } from './lib/invocation.mjs';
import { claudeSettingsPaths, desktopConfigPath, runClaude, setup } from './lib/setup.mjs';
import { windowsTask } from './lib/windows-task.mjs';
import { listTemplates, loadTemplate } from './lib/templates.mjs';
import { EXPORT_FORMATS, exportUrl, fetchExport, importPatch } from './lib/transfer.mjs';
import { errorCause, errorCode, errorMessage, isObject } from './lib/errors.mjs';

// Types: this file stays plain JavaScript, run by node alone; its JSDoc types are what TypeScript
// checks it against (tsconfig.scripts.json) and what the tests that import it see.
/** @import { BoardSchema, Env, FetchLike } from './lib/types.d.mts' */
/** @typedef {import('./lib/types.d.mts').ToolCallResult} ToolCallResult */
/** @typedef {import('./lib/types.d.mts').McpClient} McpClient */
/** @typedef {(args: string[], cwd: string) => Promise<string>} Git */
/** @typedef {Record<string, string | true>} Flags */
/** @typedef {{ path: string, state: string, staged: boolean }} FileChange */
/** @typedef {{ branch: string, oid?: string, upstream?: string, ahead: number, behind: number, files: FileChange[] }} GitStatus */
/** @typedef {{ hash: string, subject?: string, author?: string, date?: string }} GitCommit */
/** @typedef {GitStatus & { name: string, top: string, commits: GitCommit[] }} GitSnapshot */
/** @typedef {{ id: string, title: string, span?: number, tone?: string, source?: string, content: { type: string, [key: string]: unknown } }} CardInput */
/**
 * What run takes besides argv: every side channel can be replaced (tests, the npx launcher).
 * @typedef {object} RunOptions
 * @property {FetchLike} [fetch]
 * @property {(text: string) => void} [stdout]
 * @property {(text: string) => void} [stderr]
 * @property {() => Promise<string>} [stdin]
 * @property {Env} [env]
 * @property {string} [cwd]
 * @property {Git} [git]
 * @property {McpClient} [client]
 * @property {number} [timeoutMs]
 * @property {string} [node]
 * @property {string} [cli]
 * @property {string} [npx] hooks, setup and claude-hook: the npx a hook calls when the CLI runs from npm's npx cache.
 * @property {(file: string) => boolean} [exists] hook check and setup --check: replaces existsSync.
 * @property {(args: string[]) => Promise<{ code: number, stdout: string, stderr: string, missing: boolean }>} [claude] setup: replaces the claude CLI runner.
 * @property {string} [desktopFile] setup: replaces the Claude Desktop config path.
 * @property {(args: string[]) => Promise<{ code: number, stdout: string, stderr: string, missing?: boolean }>} [schtasks] setup --windows: replaces the schtasks.exe runner.
 * @property {string} [platform] setup --windows: replaces process.platform.
 * @property {string[]} [claudeSettingsFiles] setup --check: the Claude Code settings files searched for an outdated claude-hook entry.
 * @property {NodeJS.ReadableStream} [stdinStream] mcp-bridge: the stream read line by line instead of process.stdin.
 * @property {() => Date} [now]
 * @property {string} [templatesDir]
 * @property {BoardSchema | null} [schema] restore-backup: the board schema used before any write (null: server validation only).
 * @property {number} [hookTimeoutMs]
 * @property {string} [hookStateDir] claude-hook: where the Task tools' list of each session is kept (default: a folder in the OS temp dir).
 */
/** @typedef {RunOptions & Required<Pick<RunOptions, 'fetch' | 'stdout' | 'stderr' | 'stdin' | 'env' | 'cwd' | 'git'>>} IO */

/** The revision this client speaks; the server answers with the one it settled on. */
export const PROTOCOL_VERSION = '2025-11-25';
export const HOOKS = ['post-commit', 'post-merge', 'post-checkout'];
export const MARK_START = '# >>> board-ai >>>';
export const MARK_END = '# <<< board-ai <<<';
const ENVELOPE = new Set(['title', 'subtitle', 'section', 'span', 'size', 'tone', 'source', 'staleAfter']);
const NUMERIC = new Set(['span', 'staleAfter']);
const SHELLS = /^#!\s*(\/usr\/bin\/env\s+)?(\/(usr\/)?bin\/)?(sh|bash|dash|zsh|ksh)\b/;
/** Same rule as ID_PATTERN in src/lib/board/schema.ts: the board name ends up inside a hook script. */
const BOARD_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const USAGE = `Usage: board <command> [options]

  get <board> [--full] [--cards a,b]          Read a board (summary by default)
  put <board> <cards.json|->                  Add or replace cards (one card, an array, or {"cards": [...]})
  patch <board> <card> [field=text] [field:=json] [--content-json '{...}']
                                              Update fields of one card (envelope fields: ${[...ENVELOPE].join(', ')};
                                              any other field goes into the content)
  append <board> <card> <path> <json> [--keep N]
                                              Append values to a content array (rows, lines, sparkline...)
  apply <board> <board.json|-> [--prune]      Settings and cards in one atomic write
  hook install|uninstall|check [--board repo] [--dir .] [--allow-worktree-hooks]
                                              Git hooks that keep a board of the repository up to date
                                              (a core.hooksPath inside the work tree needs --allow-worktree-hooks;
                                              check reports hooks whose node or CLI file no longer exists)
  git-refresh [--board repo] [--dir .]        What the hooks run: branch, status and recent commits

  setup [--desktop] [--check] [--remove] [--dry-run] [--force]
                                              Register this board's MCP server in Claude Code (user scope)
                                              and, with --desktop, in Claude Desktop (through mcp-bridge)
  setup --windows [--check] [--remove] [--dry-run] [--force]
                                              Windows only: a scheduled task of the current user (no admin
                                              rights) that starts the board at logon, hidden, without opening
                                              the browser; --check shows what it runs
  mcp-bridge [--url <mcp url>]                stdio MCP server relaying to the HTTP endpoint (for Claude Desktop)
  backup [--out <folder>] [--with-history]    Copy boards, sources.json and (optionally) the history to a folder
  restore-backup <folder> [--force] [--with-sources]
                                              Put a backup back through the server (validated; never
                                              overwrites without --force; sources.json only with
                                              --with-sources, after showing what it can reach)
  templates                                   List the skeleton boards
  new <template> <board>                      Create a board from a template (never overwrites)
  export <board> [--format md|csv|html] [--card <card>] [-o <file>]
                                              Download a board (csv needs --card)
  import-csv <board> <card> <file.csv|-> [--key <column>] [--delimiter ,] [--decimal .] [--encoding utf8]
                                              Fill a table or chart card from a CSV file; with --key, rows
                                              with the same key are replaced and others appended
  claude-hook [--board session] [--print-config]
                                              Claude Code hook (JSON on stdin): TodoWrite and Task* -> plan, Stop -> journal.
                                              Always exits 0. --print-config prints the settings.json block

Write commands accept --expected-version N. The server is BOARD_PUBLIC_URL, or http://127.0.0.1:$PORT (default 3333).
Board commands accept --ws <workspace> (or BOARD_WS) to work in a workspace declared in workspaces.json;
export, backup and restore-backup only cover the default workspace.`;

/** An error whose message is meant for the user as is; code is the process exit code. */
export class CliError extends Error {
  /**
   * @param {string} message
   * @param {number} [code]
   */
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

/** @param {Env} [env] */
export function baseUrl(env = process.env) {
  // An empty variable (as a hook environment may carry) counts as unset.
  return (env.BOARD_PUBLIC_URL || `http://127.0.0.1:${env.PORT || 3333}`).replace(/\/$/, '');
}

/**
 * Messages carried by an SSE-framed response: each event's data lines joined, parsed as JSON.
 * @param {string} text
 * @returns {unknown[]}
 */
export function parseSse(text) {
  /** @type {unknown[]} */
  const messages = [];
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (data) messages.push(JSON.parse(data));
  }
  return messages;
}

/**
 * A minimal MCP client: initialize once, then tools/call. Handles both response framings the
 * Streamable HTTP transport allows (a JSON body or an SSE stream).
 * @param {{ url: string, fetch?: FetchLike, timeoutMs?: number, endpoint?: string, handshake?: boolean }} options
 * @returns {McpClient}
 */
export function createClient({ url, fetch = globalThis.fetch, timeoutMs = 10_000, endpoint = '/api/mcp', handshake = true }) {
  /** @type {string | undefined} */
  let session;
  // Without the handshake (one-shot callers such as claude-hook: the endpoint serves each request
  // statelessly), every tools/call is a single POST that names the protocol revision itself.
  /** @type {string | undefined} */
  let protocol = handshake ? undefined : PROTOCOL_VERSION;
  let nextId = 1;
  /** @type {Promise<void> | undefined} */
  let ready;

  /**
   * @param {{ jsonrpc: '2.0', id?: number, method: string, params?: Record<string, unknown> }} message
   * @returns {Promise<unknown>} the reply's result (undefined for a notification)
   */
  async function post(message) {
    /** @type {Record<string, string>} */
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (session) headers['mcp-session-id'] = session;
    if (protocol) headers['mcp-protocol-version'] = protocol;
    let response;
    try {
      response = await fetch(`${url}${endpoint}`, { method: 'POST', headers, body: JSON.stringify(message), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      // fetch puts the system error in cause; a failed happy-eyeballs connect, in cause.errors.
      const cause = errorCause(error);
      const first = isObject(cause) && Array.isArray(cause.errors) ? cause.errors[0] : undefined;
      throw new CliError(`Cannot reach the board server at ${url} (${errorCode(cause) ?? errorCode(first) ?? errorMessage(error)}). Is it running?`, 3);
    }
    session = response.headers.get('mcp-session-id') ?? session;
    const type = response.headers.get('content-type') ?? '';
    const text = await response.text();
    if (message.id === undefined) return undefined; // a notification has no reply
    /** @type {unknown[]} */
    let messages;
    try {
      messages = type.includes('text/event-stream') ? parseSse(text) : [JSON.parse(text)];
    } catch {
      throw new CliError(`The board server answered HTTP ${response.status}: ${text.slice(0, 200)}`);
    }
    const reply = messages.flat().find((m) => isObject(m) && m.id === message.id);
    if (isObject(reply) && reply.error) {
      const { code, message: detail } = isObject(reply.error) ? reply.error : {};
      throw new CliError(`MCP error ${code}: ${detail}`);
    }
    if (!isObject(reply)) throw new CliError(`The board server answered HTTP ${response.status} without a reply to ${message.method}.`);
    return reply.result;
  }

  async function initialize() {
    const result = await post({
      jsonrpc: '2.0',
      id: nextId++,
      method: 'initialize',
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'board-cli', version: '1.0.0' } },
    });
    const version = isObject(result) ? result.protocolVersion : undefined;
    protocol = typeof version === 'string' ? version : undefined;
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  return {
    /**
     * Calls a tool; a tool error (isError) becomes a CliError carrying the server's text.
     * @param {string} name
     * @param {Record<string, unknown>} args
     * @returns {Promise<ToolCallResult>}
     */
    async callTool(name, args) {
      if (handshake) {
        ready ??= initialize();
        await ready;
      }
      const reply = await post({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name, arguments: args } });
      /** @type {Record<PropertyKey, unknown>} */
      const result = isObject(reply) ? reply : {};
      /** @type {unknown[]} */
      const content = Array.isArray(result.content) ? result.content : [];
      const text = content
        .filter((c) => isObject(c) && c.type === 'text')
        .map((c) => (isObject(c) ? c.text : undefined))
        .join('\n');
      if (result.isError) throw new CliError(text || `${name} failed.`);
      return { text, structured: isObject(result.structuredContent) ? result.structuredContent : undefined };
    },
  };
}

/**
 * The encodings import-csv reads.
 * @param {string} value
 * @returns {value is BufferEncoding}
 */
const isEncoding = (value) => ['utf8', 'utf-8', 'latin1', 'utf16le'].includes(value);

/** Positional arguments and flags; flags in VALUED take the next argument (or --flag=value). */
const VALUED = new Set(['keep', 'board', 'dir', 'content-json', 'cards', 'expected-version', 'out', 'format', 'card', 'key', 'delimiter', 'decimal', 'encoding', 'url', 'ws']);

/**
 * The MCP endpoint of a workspace (--ws or BOARD_WS): /api/mcp/<ws>, or /api/mcp for the default
 * one. Workspaces are declared by the user in workspaces.json; the CLI only picks one.
 * @param {Flags} flags
 * @param {Env} env
 */
export function mcpEndpoint(flags, env) {
  const ws = typeof flags.ws === 'string' ? flags.ws : env.BOARD_WS || undefined;
  if (ws === undefined) return '/api/mcp';
  if (!BOARD_ID.test(ws)) throw new CliError(`Invalid workspace name "${ws}" (a-z, 0-9, - and _).`, 2);
  return `/api/mcp/${ws}`;
}
/**
 * export, backup and restore-backup only cover the default workspace: there is no workspace export
 * route, and the backup copies BOARD_DATA_DIR. Silently ignoring --ws would hand back another
 * workspace's board or an incomplete backup, so it is refused.
 * @param {string} name
 * @param {Flags} flags
 * @param {Env} env
 */
function defaultWorkspaceOnly(name, flags, env) {
  const ws = typeof flags.ws === 'string' ? flags.ws : env.BOARD_WS || undefined;
  if (ws !== undefined) {
    const from = typeof flags.ws === 'string' ? '--ws' : 'BOARD_WS';
    throw new CliError(`"${name}" only covers the default workspace; remove ${from} (workspace "${oneLine(ws)}") to run it.`, 2);
  }
}

/**
 * @param {string[]} argv
 * @returns {{ positional: string[], flags: Flags }}
 */
export function parseArgs(argv) {
  /** @type {string[]} */
  const positional = [];
  /** @type {Flags} */
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '-o') {
      const value = argv[++i];
      if (value === undefined) throw new CliError('-o needs a value.', 2);
      flags.out = value;
      continue;
    }
    if (!arg.startsWith('--') || arg === '--') {
      positional.push(arg);
      continue;
    }
    const [name = '', inline] = arg.slice(2).split(/=(.*)/s);
    if (VALUED.has(name)) {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new CliError(`--${name} needs a value.`, 2);
      flags[name] = value;
    } else if (inline !== undefined) {
      throw new CliError(`--${name} takes no value.`, 2);
    } else {
      flags[name] = true;
    }
  }
  return { positional, flags };
}

/**
 * @param {string} text
 * @param {string} what
 * @returns {unknown}
 */
function json(text, what) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new CliError(`${what} is not valid JSON: ${errorMessage(error)}`, 2);
  }
}

/**
 * @param {unknown} value
 * @param {string} flag
 */
function int(value, flag) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new CliError(`--${flag} must be a whole number (got "${value}").`, 2);
  return n;
}

/**
 * field=text sets a string, field:=json a JSON value; envelope fields go to the card, the rest to its content.
 * @param {string[]} items
 * @returns {{ patch: Record<string, unknown>, content: Record<string, unknown> }}
 */
export function parseAssignments(items) {
  /** @type {Record<string, unknown>} */
  const patch = {};
  /** @type {Record<string, unknown>} */
  const content = {};
  for (const item of items) {
    const match = /^([A-Za-z][A-Za-z0-9]*)(:?=)(.*)$/s.exec(item);
    if (!match) throw new CliError(`Expected field=text or field:=json, got "${item}".`, 2);
    // All three groups always take part in a match.
    const [, key = '', op = '', raw = ''] = match;
    let value = op === ':=' ? json(raw, `The value of ${key}`) : raw;
    if (op === '=' && NUMERIC.has(key)) value = Number.isFinite(Number(raw)) && raw.trim() !== '' ? Number(raw) : raw;
    if (ENVELOPE.has(key)) patch[key] = value;
    else content[key] = value;
  }
  return { patch, content };
}

/**
 * @param {string[]} positional
 * @param {number} count
 * @param {string} usage
 */
function need(positional, count, usage) {
  if (positional.length < count) throw new CliError(`Usage: board ${usage}`, 2);
}

/** @param {Flags} flags */
function versionOpt(flags) {
  return flags['expected-version'] === undefined ? {} : { expectedVersion: int(flags['expected-version'], 'expected-version') };
}

/**
 * @param {string} source
 * @param {IO} io
 * @returns {Promise<string>}
 */
async function readInput(source, io) {
  if (source === '-') return io.stdin();
  try {
    return await readFile(path.resolve(io.cwd, source), 'utf8');
  } catch (error) {
    throw new CliError(`Cannot read ${source}: ${errorCode(error) ?? errorMessage(error)}`, 2);
  }
}

/** First line of a tool result; the rest is compact JSON shown only by get. */
/** @param {string} text */
const headline = (text) => text.split('\n', 1)[0] ?? text;

// ---------- git ----------

/**
 * Runs git with fixed arguments and no shell: nothing from the command line reaches a shell.
 * @param {string[]} args
 * @param {string} cwd
 * @returns {Promise<string>}
 */
export function runGit(args, cwd) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new CliError(`git ${args[0]} failed: ${(stderr || error.message).trim()}`));
      else resolve(stdout);
    });
  });
}

const STATE = new Map([
  ['M', 'Modifié'],
  ['T', 'Modifié'],
  ['A', 'Ajouté'],
  ['D', 'Supprimé'],
  ['R', 'Renommé'],
  ['C', 'Copié'],
]);

/**
 * Parses `git status --porcelain=v2 --branch -z`, the format git keeps stable for scripts.
 * @param {string} out
 * @returns {GitStatus}
 */
export function parseStatus(out) {
  /** @type {GitStatus} */
  const status = { branch: '', upstream: undefined, ahead: 0, behind: 0, files: [] };
  const tokens = out.split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? '';
    if (t.startsWith('# branch.head ')) status.branch = t.slice(14);
    else if (t.startsWith('# branch.oid ')) status.oid = t.slice(13);
    else if (t.startsWith('# branch.upstream ')) status.upstream = t.slice(18);
    else if (t.startsWith('# branch.ab ')) {
      const [, ahead, behind] = /\+(\d+) -(\d+)/.exec(t) ?? [];
      status.ahead = Number(ahead ?? 0);
      status.behind = Number(behind ?? 0);
    } else if (t.startsWith('1 ') || t.startsWith('2 ')) {
      const fields = t.split(' ');
      // XY: the staged (index) and unstaged (work tree) states, "." when unchanged.
      const xy = fields[1] ?? '..';
      const file = fields.slice(t.startsWith('1 ') ? 8 : 9).join(' ');
      if (t.startsWith('2 ')) i++; // the original path of a rename follows in its own token
      const staged = xy.charAt(0) !== '.';
      const code = staged ? xy.charAt(0) : xy.charAt(1);
      status.files.push({ path: file, state: STATE.get(code) ?? 'Modifié', staged });
    } else if (t.startsWith('u ')) {
      status.files.push({ path: t.split(' ').slice(10).join(' '), state: 'Conflit', staged: false });
    } else if (t.startsWith('? ')) {
      status.files.push({ path: t.slice(2), state: 'Non suivi', staged: false });
    }
  }
  return status;
}

/**
 * @param {string} dir
 * @param {Git} [git]
 * @returns {Promise<GitSnapshot>}
 */
export async function gitSnapshot(dir, git = runGit) {
  const top = (await git(['rev-parse', '--show-toplevel'], dir)).trim();
  const status = parseStatus(await git(['status', '--porcelain=v2', '--branch', '-z'], top));
  // A repository without commits has no log yet.
  const log = await git(['log', '-n', '10', '--format=%h%x1f%s%x1f%an%x1f%cI'], top).catch(() => '');
  const commits = log
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash = '', subject, author, date] = line.split('\x1f');
      return { hash, subject, author, date };
    });
  return { name: path.basename(top), top, ...status, commits };
}

const FILE_STATUS = new Map([
  ['Conflit', 'error'],
  ['Non suivi', 'info'],
]);
const MAX_FILES = 200;
const SOURCE = 'git (hook board-ai)';

/**
 * The three cards a repository board shows. Card text is French, like the rest of the page.
 * @param {GitSnapshot} snap
 * @returns {[
 *   CardInput & { content: { type: 'kpi', value: string, caption: string, status: string } },
 *   CardInput & { tone: string, content: { type: 'status', items: { label: string, status: string, detail?: string }[] } },
 *   CardInput & { content: { type: 'table', columns: unknown[], rows: Record<string, string>[] } },
 * ]}
 */
export function gitCards(snap) {
  const detached = snap.branch === '(detached)';
  const branch = detached ? `détachée (${(snap.oid ?? '').slice(0, 7)})` : snap.branch;
  const conflicts = snap.files.some((f) => f.state === 'Conflit');
  const shown = snap.files.length > MAX_FILES ? snap.files.slice(0, MAX_FILES - 1) : snap.files;
  /** @type {{ label: string, status: string, detail?: string }[]} */
  const items = shown.map((f) => ({ label: f.path.slice(0, 200), status: FILE_STATUS.get(f.state) ?? 'warning', detail: f.staged ? `${f.state} (indexé)` : f.state }));
  if (shown.length < snap.files.length) items.push({ label: `… et ${snap.files.length - shown.length} autres fichiers`, status: 'info' });
  return [
    {
      id: 'git-branch',
      title: 'Branche',
      span: 4,
      source: SOURCE,
      content: {
        type: 'kpi',
        value: branch,
        caption: snap.upstream ? `${snap.ahead} en avance · ${snap.behind} en retard sur ${snap.upstream}` : 'Aucune branche distante suivie',
        status: detached || snap.behind ? 'warning' : 'ok',
      },
    },
    {
      id: 'git-status',
      title: 'Modifications en cours',
      span: 8,
      tone: conflicts ? 'error' : snap.files.length ? 'warning' : 'success',
      source: SOURCE,
      content: { type: 'status', items: items.length ? items : [{ label: 'Rien à valider, arbre de travail propre', status: 'ok' }] },
    },
    {
      id: 'git-commits',
      title: 'Derniers commits',
      span: 12,
      source: SOURCE,
      content: {
        type: 'table',
        columns: [
          { key: 'hash', header: 'Commit' },
          { key: 'subject', header: 'Message' },
          { key: 'author', header: 'Auteur' },
          { key: 'date', header: 'Date', format: 'date' },
        ],
        rows: snap.commits.map((c) => ({ hash: c.hash, subject: (c.subject ?? '').slice(0, 2000), author: c.author ?? '', date: c.date ?? '' })),
      },
    },
  ];
}

// ---------- hooks ----------

/** @param {unknown} s */
const sh = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
/** @param {string} p */
const slash = (p) => p.split(path.sep).join('/');
// A line break in a comment would end it, and sh would run the rest as a command.
/** @param {unknown} s */
const oneLine = (s) => String(s).replace(/[\r\n]+/g, ' ');

/** @param {{ board: string, top: string, node?: string, cli?: string, env?: Env, npx?: string }} options */
export function hookBlock({ board, top, node = process.execPath, cli = fileURLToPath(import.meta.url), env = process.env, npx }) {
  // Absolute node path: GUI git clients often run hooks without the user's PATH. Run through npx,
  // the CLI sits in npm's cache, which npm may clear: the hook then calls npx with the release URL.
  const prefix = cliPrefix({ node, cli, env, npx }).map((word) => sh(slash(word)));
  return [
    MARK_START,
    `# Refreshes the "${oneLine(board)}" board after git changes. Remove with: board hook uninstall --dir ${oneLine(sh(slash(top)))}`,
    `${prefix.join(' ')} git-refresh --board ${sh(board)} --dir ${sh(slash(top))} >/dev/null 2>&1 || true`,
    MARK_END,
  ].join('\n');
}

/**
 * @param {string} text
 * @returns {string | null} the text without the board block, null when it holds no whole block
 */
function stripBlock(text) {
  const start = text.indexOf(MARK_START);
  const end = text.indexOf(MARK_END, start);
  if (start < 0 || end < 0) return null;
  let after = end + MARK_END.length;
  if (text[after] === '\r') after++;
  if (text[after] === '\n') after++;
  return text.slice(0, start) + text.slice(after);
}

/**
 * @param {string} file
 * @returns {Promise<string | null>}
 */
async function readOptional(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
}

/**
 * @param {string} root
 * @param {string} target
 */
const within = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/**
 * Finds the hooks folder, refusing one inside the work tree unless allowed: a core.hooksPath
 * like .githooks is usually committed, and our block holds this machine's absolute paths.
 * @param {string} dir
 * @param {Git} git
 * @param {boolean} allowWorktree
 */
async function hooksDir(dir, git, allowWorktree) {
  const top = (await git(['rev-parse', '--show-toplevel'], dir)).trim();
  // --git-path follows core.hooksPath and worktrees, unlike a hard-coded .git/hooks.
  const hooks = path.resolve(top, (await git(['rev-parse', '--git-path', 'hooks'], top)).trim());
  const gitDir = path.resolve(top, (await git(['rev-parse', '--git-common-dir'], top)).trim());
  if (!allowWorktree && within(top, hooks) && !within(gitDir, hooks)) {
    throw new CliError(`The hooks folder ${slash(hooks)} (core.hooksPath) is inside the work tree, where it may be committed along with this machine's paths. Pass --allow-worktree-hooks to use it anyway.`);
  }
  return { top, hooks };
}

/**
 * A symbolic link is never written through: it may point at a tracked or shared file.
 * @param {string} file
 */
async function isLink(file) {
  try {
    return (await lstat(file)).isSymbolicLink();
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Installs the board block in each hook. A hook of ours is updated; a foreign shell hook gets the
 * block inserted after its shebang (so a final `exit` in it cannot skip ours, and ours never
 * exits); any other hook is left untouched and reported.
 * @param {{ dir: string, board: string, git?: Git, node?: string, cli?: string, env?: Env, npx?: string, allowWorktree?: boolean }} options
 * @returns {Promise<{ top: string, hooks: string, report: string[], refused: string[] }>}
 */
export async function installHooks({ dir, board, git = runGit, node, cli, env, npx, allowWorktree = false }) {
  if (!BOARD_ID.test(board)) throw new CliError(`Invalid board "${oneLine(board)}": use 1-64 lowercase letters, digits, "-" or "_", starting with a letter or digit.`, 2);
  const { top, hooks } = await hooksDir(dir, git, allowWorktree);
  const block = hookBlock({ board, top, node, cli, env, npx });
  /** @type {string[]} */
  const report = [];
  /** @type {string[]} */
  const refused = [];
  for (const name of HOOKS) {
    const file = path.join(hooks, name);
    if (await isLink(file)) {
      refused.push(`${name}: left untouched, it is a symbolic link; call the CLI from its target yourself:\n  ${block.split('\n')[2]}`);
      continue;
    }
    const existing = await readOptional(file);
    let next;
    if (existing === null) {
      next = `#!/bin/sh\n${block}\nexit 0\n`;
      report.push(`${name}: installed`);
    } else if (existing.includes(MARK_START)) {
      const stripped = stripBlock(existing);
      if (stripped === null) {
        // The end marker was removed by hand: where our block ends is unknown, so nothing is rewritten.
        refused.push(`${name}: left untouched, its board-ai block has no "${MARK_END}" line; fix or remove the block by hand, then run board hook install again.`);
        continue;
      }
      const [shebang, ...rest] = stripped.split('\n');
      next = [shebang, block, ...rest].join('\n');
      report.push(`${name}: updated`);
    } else if (SHELLS.test(existing)) {
      const [shebang, ...rest] = existing.split('\n');
      next = [shebang, block, ...rest].join('\n');
      report.push(`${name}: added to the existing hook`);
    } else {
      refused.push(`${name}: left untouched, it is not a shell script; call the CLI from it yourself:\n  ${block.split('\n')[2]}`);
      continue;
    }
    await writeFile(file, next, 'utf8');
    await chmod(file, 0o755);
  }
  return { top, hooks, report, refused };
}

/**
 * Removes the board block; a hook that held nothing else is deleted.
 * @param {{ dir: string, git?: Git, allowWorktree?: boolean }} options
 * @returns {Promise<{ hooks: string, report: string[] }>}
 */
export async function uninstallHooks({ dir, git = runGit, allowWorktree = false }) {
  const { hooks } = await hooksDir(dir, git, allowWorktree);
  /** @type {string[]} */
  const report = [];
  for (const name of HOOKS) {
    const file = path.join(hooks, name);
    if (await isLink(file)) continue;
    const existing = await readOptional(file);
    const stripped = existing === null ? null : stripBlock(existing);
    if (stripped === null) continue;
    if (/^#![^\n]*\n?(exit 0\s*)?$/.test(stripped.trim() + '\n')) {
      await rm(file, { force: true });
      report.push(`${name}: removed`);
    } else {
      await writeFile(file, stripped, 'utf8');
      report.push(`${name}: board block removed, the rest of the hook kept`);
    }
  }
  return { hooks, report };
}

/**
 * Reports, for each hook holding our block, whether the command it runs can still start: the node
 * binary and the CLI file must exist (an npx command has nothing of ours to check).
 * @param {{ dir: string, git?: Git, allowWorktree?: boolean, exists?: (file: string) => boolean }} options
 * @returns {Promise<{ hooks: string, report: string[], broken: string[] }>}
 */
export async function checkHooks({ dir, git = runGit, allowWorktree = false, exists }) {
  const { hooks } = await hooksDir(dir, git, allowWorktree);
  /** @type {string[]} */
  const report = [];
  /** @type {string[]} */
  const broken = [];
  for (const name of HOOKS) {
    const text = await readOptional(path.join(hooks, name));
    if (text === null) continue;
    const start = text.indexOf(MARK_START);
    if (start < 0) continue;
    const line = text.slice(start).split('\n').find((l) => l.includes(' git-refresh '));
    const missing = line ? missingFiles(shellWords(line.trim()), exists) : [];
    if (!line) broken.push(`${name}: the board-ai block has no git-refresh command (run: board hook install).`);
    else if (missing.length) broken.push(`${name}: runs ${missing.join(' and ')}, which no longer exists (run: board hook install).`);
    else report.push(`${name}: ok`);
  }
  return { hooks, report, broken };
}

// ---------- commands ----------

/**
 * @param {{ positional: string[], flags: Flags }} parsed
 * @param {IO} io
 * @returns {Promise<number>}
 */
async function command({ positional, flags }, io) {
  const [name, ...args] = positional;
  /**
   * A positional argument after the command name; the need() check before it guarantees it is there.
   * @param {number} i
   */
  const arg = (i) => args[i] ?? '';
  const client = () => io.client ?? createClient({ url: baseUrl(io.env), fetch: io.fetch, timeoutMs: io.timeoutMs, endpoint: mcpEndpoint(flags, io.env) });
  /** @param {string} text */
  const out = (text) => io.stdout(`${text}\n`);
  switch (name) {
    case 'get': {
      need(args, 1, 'get <board> [--full] [--cards a,b]');
      const { text } = await client().callTool('board_get', {
        board: arg(0),
        mode: flags.full ? 'full' : 'summary',
        ...(typeof flags.cards === 'string' && { cards: flags.cards.split(',').filter(Boolean) }),
      });
      const [first = '', ...rest] = text.split('\n');
      out(rest.length ? JSON.stringify(JSON.parse(rest.join('\n')), null, 2) : first);
      return 0;
    }
    case 'put': {
      need(args, 2, 'put <board> <cards.json|->');
      const data = json(await readInput(arg(1), io), arg(1));
      const cards = Array.isArray(data) ? data : isObject(data) && Array.isArray(data.cards) ? data.cards : [data];
      out(headline((await client().callTool('board_put_cards', { board: arg(0), cards, ...versionOpt(flags) })).text));
      return 0;
    }
    case 'patch': {
      need(args, 2, 'patch <board> <card> [field=text] [field:=json] [--content-json {...}]');
      const { patch, content } = parseAssignments(args.slice(2));
      if (typeof flags['content-json'] === 'string') {
        const extra = json(flags['content-json'], '--content-json');
        if (!isObject(extra) || Array.isArray(extra)) throw new CliError('--content-json must be a JSON object.', 2);
        Object.assign(content, extra);
      }
      if (Object.keys(content).length) patch.content = content;
      if (!Object.keys(patch).length) throw new CliError('Nothing to change: give field=value pairs or --content-json.', 2);
      out(headline((await client().callTool('board_patch_cards', { board: arg(0), patches: [{ card: arg(1), ...patch }], ...versionOpt(flags) })).text));
      return 0;
    }
    case 'append': {
      need(args, 4, 'append <board> <card> <path> <json> [--keep N]');
      const parsed = json(arg(3), 'The values');
      /** @type {{ op: 'append', path: string, values: unknown[], keep?: number }} */
      const op = { op: 'append', path: arg(2), values: Array.isArray(parsed) ? parsed : [parsed] };
      if (flags.keep !== undefined) op.keep = int(flags.keep, 'keep');
      out(headline((await client().callTool('board_patch_cards', { board: arg(0), patches: [{ card: arg(1), ops: [op] }], ...versionOpt(flags) })).text));
      return 0;
    }
    case 'apply': {
      need(args, 2, 'apply <board> <board.json|-> [--prune]');
      const data = json(await readInput(arg(1), io), arg(1));
      const input = Array.isArray(data) ? { cards: data } : data;
      if (!isObject(input) || !Array.isArray(input.cards)) throw new CliError(`${arg(1)} must hold {"cards": [...]} (and optional settings) or an array of cards.`, 2);
      const { board: _ignored, ...rest } = input;
      out(headline((await client().callTool('board_apply', { ...rest, board: arg(0), prune: Boolean(flags.prune), ...(flags.prune && { confirm: true }), ...versionOpt(flags) })).text));
      return 0;
    }
    case 'git-refresh': {
      const board = typeof flags.board === 'string' ? flags.board : 'repo';
      const snap = await gitSnapshot(path.resolve(io.cwd, typeof flags.dir === 'string' ? flags.dir : '.'), io.git);
      const c = client();
      const { text } = await c.callTool('board_get', { board });
      if (text.includes('(version 0)')) await c.callTool('board_configure', { board, title: `Dépôt ${snap.name}`.slice(0, 120) });
      out(headline((await c.callTool('board_put_cards', { board, cards: gitCards(snap) })).text));
      return 0;
    }
    case 'hook': {
      const action = args[0];
      const dir = path.resolve(io.cwd, typeof flags.dir === 'string' ? flags.dir : '.');
      if (action === 'install') {
        const board = typeof flags.board === 'string' ? flags.board : 'repo';
        const result = await installHooks({ dir, board, git: io.git, node: io.node, cli: io.cli, env: io.env, npx: io.npx, allowWorktree: flags['allow-worktree-hooks'] === true });
        for (const line of result.report) out(line);
        for (const line of result.refused) io.stderr(`${line}\n`);
        return result.refused.length ? 1 : 0;
      }
      if (action === 'uninstall') {
        const result = await uninstallHooks({ dir, git: io.git, allowWorktree: flags['allow-worktree-hooks'] === true });
        for (const line of result.report) out(line);
        if (!result.report.length) out('No board-ai hook found.');
        return 0;
      }
      if (action === 'check') {
        const result = await checkHooks({ dir, git: io.git, allowWorktree: flags['allow-worktree-hooks'] === true, exists: io.exists });
        for (const line of result.report) out(line);
        for (const line of result.broken) io.stderr(`${line}\n`);
        if (!result.report.length && !result.broken.length) out('No board-ai hook found.');
        return result.broken.length ? 1 : 0;
      }
      throw new CliError('Usage: board hook install|uninstall|check [--board repo] [--dir .] [--allow-worktree-hooks]', 2);
    }
    case 'setup': {
      if (flags.check && flags.remove) throw new CliError('Use --check or --remove, not both.', 2);
      const action = flags.check ? 'check' : flags.remove ? 'remove' : 'add';
      if (flags.windows) {
        if ((io.platform ?? process.platform) !== 'win32') throw new CliError('board setup --windows only works on Windows: it creates a Windows scheduled task.', 2);
        if (flags.desktop) throw new CliError('Use --windows or --desktop, not both: run board setup --windows on its own.', 2);
        const result = await windowsTask({
          action,
          node: io.node ?? process.execPath,
          cli: io.cli ?? fileURLToPath(import.meta.url),
          env: io.env,
          force: flags.force === true,
          dryRun: flags['dry-run'] === true,
          ...(io.exists && { exists: io.exists }),
          ...(io.schtasks && { schtasks: io.schtasks }),
        });
        for (const line of result.lines) out(line);
        return result.ok ? 0 : 1;
      }
      const url = `${baseUrl(io.env)}/api/mcp`;
      const result = await setup({
        action,
        url,
        desktop: flags.desktop === true,
        force: flags.force === true,
        dryRun: flags['dry-run'] === true,
        node: io.node ?? process.execPath,
        cli: io.cli ?? fileURLToPath(import.meta.url),
        env: io.env,
        exists: io.exists,
        claude: io.claude ?? ((claudeArgs) => runClaude(claudeArgs)),
        ping: () => client().callTool('board_list', {}),
        desktopFile: io.desktopFile ?? desktopConfigPath({ env: io.env }),
        claudeSettingsFiles: io.claudeSettingsFiles ?? claudeSettingsPaths({ cwd: io.cwd }),
      });
      for (const line of result.lines) out(line);
      return result.ok ? 0 : 1;
    }
    case 'mcp-bridge': {
      const url = typeof flags.url === 'string' ? flags.url : `${baseUrl(io.env)}/api/mcp`;
      if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) throw new CliError(`--url must be an http(s) URL (got "${url}").`, 2);
      await runBridge({ url, fetch: io.fetch, input: io.stdinStream ?? process.stdin, write: io.stdout, log: (text) => io.stderr(`[board mcp-bridge] ${text}\n`) });
      return 0;
    }
    case 'backup': {
      defaultWorkspaceOnly(name, flags, io.env);
      const now = io.now?.() ?? new Date();
      const target = path.resolve(io.cwd, typeof flags.out === 'string' ? flags.out : path.join('data', 'backups', backupName(now)));
      const manifest = await createBackup({ ...dataPaths(io.env, io.cwd), out: target, history: flags['with-history'] === true, now });
      const parts = [`${manifest.boards.length} board(s)`, ...(manifest.sources ? ['sources.json'] : []), ...(manifest.history ? ['history'] : [])];
      out(`Backup written to ${target}: ${parts.join(', ')}.`);
      return 0;
    }
    case 'restore-backup': {
      need(args, 1, 'restore-backup <folder> [--force] [--with-sources]');
      defaultWorkspaceOnly(name, flags, io.env);
      const report = await restoreBackup({
        dir: path.resolve(io.cwd, arg(0)),
        force: flags.force === true,
        withSources: flags['with-sources'] === true,
        client: client(),
        sourcesFile: dataPaths(io.env, io.cwd).sourcesFile,
        schema: 'schema' in io ? io.schema : await loadBoardSchema(),
      });
      for (const line of report) out(line);
      return 0;
    }
    case 'templates': {
      for (const t of await listTemplates(io.templatesDir)) out(`${t.name.padEnd(12)} ${t.title}${t.description ? ` — ${t.description}` : ''}`);
      return 0;
    }
    case 'new': {
      need(args, 2, 'new <template> <board>');
      if (!BOARD_ID.test(arg(1))) throw new CliError(`Invalid board "${oneLine(arg(1))}": use 1-64 lowercase letters, digits, "-" or "_", starting with a letter or digit.`, 2);
      let input;
      try {
        input = await loadTemplate(arg(0), io.templatesDir);
      } catch (error) {
        throw new CliError(errorMessage(error), 2);
      }
      try {
        out(headline((await client().callTool('board_apply', { ...input, board: arg(1), expectedVersion: 0 })).text));
      } catch (error) {
        if (error instanceof CliError && /you expected 0/.test(error.message)) throw new CliError(`Board "${arg(1)}" already exists: "board new" never overwrites a board. Choose another id.`);
        throw error;
      }
      return 0;
    }
    case 'export': {
      need(args, 1, 'export <board> [--format md|csv|html] [--card <card>] [-o <file>]');
      defaultWorkspaceOnly(name, flags, io.env);
      const format = typeof flags.format === 'string' ? flags.format : 'md';
      if (!EXPORT_FORMATS.includes(format)) throw new CliError(`--format must be one of ${EXPORT_FORMATS.join(', ')} (got "${format}").`, 2);
      if (!BOARD_ID.test(arg(0))) throw new CliError(`Invalid board "${oneLine(arg(0))}".`, 2);
      let body;
      try {
        body = await fetchExport({ url: exportUrl(baseUrl(io.env), arg(0), { format, card: typeof flags.card === 'string' ? flags.card : undefined }), fetch: io.fetch, timeoutMs: io.timeoutMs });
      } catch (error) {
        throw new CliError(errorMessage(error), isObject(error) && error.unreachable ? 3 : 1);
      }
      if (typeof flags.out === 'string') {
        const file = path.resolve(io.cwd, flags.out);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, body);
        out(`Exported "${arg(0)}" (${format}) to ${file}`);
      } else io.stdout(body.toString('utf8'));
      return 0;
    }
    case 'import-csv': {
      need(args, 3, 'import-csv <board> <card> <file.csv|-> [--key <column>] [--delimiter ,] [--decimal .] [--encoding utf8]');
      const [board = '', card = '', source = ''] = args;
      const encoding = typeof flags.encoding === 'string' ? flags.encoding : 'utf8';
      if (!isEncoding(encoding)) throw new CliError('--encoding must be utf8, latin1 or utf16le.', 2);
      const decimal = typeof flags.decimal === 'string' ? flags.decimal : '.';
      if (decimal !== '.' && decimal !== ',') throw new CliError('--decimal must be "." or ",".', 2);
      let text;
      if (source === '-') text = await io.stdin();
      else {
        try {
          text = (await readFile(path.resolve(io.cwd, source))).toString(encoding);
        } catch (error) {
          throw new CliError(`Cannot read ${source}: ${errorCode(error) ?? errorMessage(error)}`, 2);
        }
      }
      const c = client();
      const got = await c.callTool('board_get', { board, cards: [card] });
      /** @type {unknown} */
      let type;
      try {
        /** @type {unknown} */
        const data = JSON.parse(got.text.split('\n').slice(1).join('\n'));
        const details = isObject(data) && Array.isArray(data.details) ? data.details : [];
        const detail = details.find((d) => isObject(d) && d.id === card);
        type = isObject(detail) && isObject(detail.content) ? detail.content.type : undefined;
      } catch {
        type = undefined;
      }
      if (!type || typeof type !== 'string') throw new CliError(`Card "${card}" is not on board "${board}": create it first (a table or chart card).`);
      let result;
      try {
        result = importPatch({ card, text, type, key: typeof flags.key === 'string' ? flags.key : undefined, delimiter: typeof flags.delimiter === 'string' ? flags.delimiter : ',', decimal });
      } catch (error) {
        throw new CliError(errorMessage(error), 2);
      }
      if (!result.count && result.patch.ops) throw new CliError('The file holds no rows to import.', 2);
      const { text: reply } = await c.callTool('board_patch_cards', { board, patches: [result.patch], ...versionOpt(flags) });
      out(`${result.count} row(s) imported. ${headline(reply)}`);
      return 0;
    }
    case 'claude-hook': {
      const board = typeof flags.board === 'string' ? flags.board : HOOK_BOARD;
      if (!BOARD_ID.test(board)) throw new CliError(`Invalid board "${oneLine(board)}".`, 2);
      if (flags['print-config']) {
        const node = io.node ?? process.execPath;
        const cli = io.cli ?? fileURLToPath(import.meta.url);
        const prefix = cliPrefix({ node, cli, env: io.env, npx: io.npx });
        out(JSON.stringify(hookSettings({ node, cli, prefix, board }), null, 2));
        return 0;
      }
      // A hook must never slow down or fail Claude: bounded in time, and every error is swallowed.
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      try {
        // One POST per event: no MCP handshake (see createClient).
        const hookClient = io.client ?? createClient({ url: baseUrl(io.env), fetch: io.fetch, timeoutMs: io.timeoutMs, endpoint: mcpEndpoint(flags, io.env), handshake: false });
        const work = (async () => claudeHook({ raw: await io.stdin(), board, client: hookClient, now: io.now?.() ?? new Date(), ...(io.hookStateDir && { stateDir: io.hookStateDir }) }))();
        /** @type {Promise<never>} */
        const limit = new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`gave up after ${io.hookTimeoutMs ?? HOOK_TIMEOUT_MS} ms`)), io.hookTimeoutMs ?? HOOK_TIMEOUT_MS);
        });
        const done = await Promise.race([work, limit]);
        if (flags.verbose) io.stderr(`board claude-hook: ${done}\n`);
      } catch (error) {
        io.stderr(`board claude-hook: ${errorMessage(error)}\n`);
      } finally {
        clearTimeout(timer);
      }
      return 0;
    }
    case undefined:
    case 'help':
      out(USAGE);
      return 0;
    default:
      throw new CliError(`Unknown command "${name}".\n${USAGE}`, 2);
  }
}

/** @returns {Promise<string>} */
async function readStdin() {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Runs one command and returns the exit code. Every side channel is injectable (fetch, git,
 * streams), so tests drive the real route handler without a server or a terminal.
 * @param {string[]} argv
 * @param {RunOptions} [overrides]
 * @returns {Promise<number>}
 */
export async function run(argv, overrides = {}) {
  /** @type {IO} */
  const io = {
    fetch: globalThis.fetch,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    stdin: readStdin,
    env: process.env,
    cwd: process.cwd(),
    git: runGit,
    ...overrides,
  };
  try {
    return await command(parseArgs(argv), io);
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return error instanceof CliError ? error.code : 1;
  }
}

function isMain() {
  const script = process.argv[1];
  if (!script) return false;
  try {
    return realpathSync(script) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const argv = process.argv.slice(2);
  // git-refresh and claude-hook run from hooks: a slow or stopped server must never hold up or
  // fail a git command or Claude.
  const fromHook = argv[0] === 'git-refresh' || argv[0] === 'claude-hook';
  const code = await run(argv, fromHook ? { timeoutMs: 3000 } : {});
  process.exitCode = fromHook ? 0 : code;
  // A stdin that never closes would otherwise keep the hook process alive.
  if (argv[0] === 'claude-hook') process.exit(0);
}
