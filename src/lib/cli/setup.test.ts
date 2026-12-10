import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as cli from '../../../scripts/board.mjs';
import { RELEASE_URL } from '../../../scripts/lib/invocation.mjs';
import { hookSettings } from '../../../scripts/lib/claude-hook.mjs';
import { bridgeUrl, claudeSettingsPaths, desktopConfigPath, registeredUrl, resolveClaude, runClaude } from '../../../scripts/lib/setup.mjs';

const MCP_URL = 'http://127.0.0.1:3333/api/mcp';
// A real binary: setup --check reports a Desktop entry whose node no longer exists.
const NODE = process.execPath;
let dir: string;
let desktopFile: string;
let out: string;
let calls: string[][];
let registered: string | undefined;
let missing: boolean;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'board-setup-'));
  desktopFile = path.join(dir, 'Claude', 'claude_desktop_config.json');
  out = '';
  calls = [];
  registered = undefined;
  missing = false;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A fake claude CLI keeping one registration in memory. */
async function claude(args: string[]) {
  calls.push(args);
  if (missing) return { code: -1, stdout: '', stderr: '', missing: true };
  if (args[1] === 'get') return registered ? { code: 0, stdout: `board:\n  Scope: User config\n  Type: http\n  URL: ${registered}\n`, stderr: '', missing: false } : { code: 1, stdout: '', stderr: 'No MCP server found', missing: false };
  if (args[1] === 'add') {
    registered = args.at(-1);
    return { code: 0, stdout: 'Added', stderr: '', missing: false };
  }
  if (args[1] === 'remove') {
    registered = undefined;
    return { code: 0, stdout: 'Removed', stderr: '', missing: false };
  }
  return { code: 1, stdout: '', stderr: 'unknown', missing: false };
}
const ping = async (_url: string, init: RequestInit) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(String(init.body)).id ?? null, result: { protocolVersion: '2025-11-25', content: [{ type: 'text', text: 'No board yet' }] } }), {
    headers: { 'content-type': 'application/json' },
  });
const down = async () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));

function setup(argv: string[], over: cli.RunOptions = {}) {
  return cli.run(['setup', ...argv], { claude, desktopFile, claudeSettingsFiles: [], node: NODE, cli: path.join(dir, 'board.mjs'), env: {}, fetch: ping as never, stdout: (t) => (out += t), stderr: (t) => (out += t), ...over });
}

const failing = async (args: string[]) => (args[1] === 'get' ? { code: 1, stdout: '', stderr: '', missing: false } : { code: 1, stdout: '', stderr: 'denied', missing: false });
const failingRemove = async (args: string[]) => (args[1] === 'get' ? { code: 0, stdout: `URL: ${MCP_URL}`, stderr: '', missing: false } : { code: 1, stdout: 'nope', stderr: '', missing: false });
const hook = (extra: object) => ({ type: 'command', command: '"node" "board.mjs" claude-hook --board session', ...extra });
describe('setup for Claude Code', () => {
  it('registers once, refuses to replace without --force, checks and removes', async () => {
    expect(await setup([])).toBe(0);
    expect(calls.at(-1)).toEqual(['mcp', 'add', '--transport', 'http', '--scope', 'user', 'board', MCP_URL]);
    expect(out).toContain('Claude Code: registered "board" at');
    out = '';
    expect(await setup([])).toBe(0);
    expect(out).toContain('already registered');

    registered = 'http://elsewhere/api/mcp';
    out = '';
    expect(await setup([])).toBe(1);
    expect(out).toContain('already registered with http://elsewhere/api/mcp; pass --force');
    out = '';
    expect(await setup(['--check'])).toBe(1);
    expect(out).toContain('points to http://elsewhere/api/mcp');
    out = '';
    expect(await setup(['--remove'])).toBe(1);
    out = '';
    expect(await setup(['--force', '--dry-run'])).toBe(0);
    expect(out).toContain('would run: claude mcp remove board --scope user && claude mcp add');
    expect(registered).toBe('http://elsewhere/api/mcp');
    expect(await setup(['--force'])).toBe(0);
    expect(registered).toBe(MCP_URL);

    out = '';
    expect(await setup(['--check'])).toBe(0);
    expect(out).toBe(`Server: answers at ${MCP_URL}\nClaude Code: registered, ${MCP_URL}\n`);
    out = '';
    expect(await setup(['--remove', '--dry-run'])).toBe(0);
    expect(out).toContain('would run: claude mcp remove board --scope user');
    expect(await setup(['--remove'])).toBe(0);
    expect(registered).toBeUndefined();
    out = '';
    expect(await setup(['--remove'])).toBe(0);
    expect(out).toContain('nothing to remove');
    out = '';
    expect(await setup(['--check'], { fetch: down as never })).toBe(1);
    expect(out).toContain('Server: no answer');
    expect(out).toContain('"board" is not registered');
  });

  it('--check flags an outdated claude-hook entry in the Claude Code settings', async () => {
    registered = MCP_URL;
    const user = path.join(dir, 'user-settings.json');
    const project = path.join(dir, 'project-settings.json');
    await writeFile(user, JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'TodoWrite', hooks: [hook({ timeout: 5 })] }], Stop: [{ hooks: [hook({ timeout: 5 })] }] } }));
    await writeFile(project, 'not json');
    const files = [user, project, path.join(dir, 'absent.json')];
    expect(await setup(['--check'], { claudeSettingsFiles: files })).toBe(1);
    expect(out).toContain(`Claude Code hook: old claude-hook config in ${user} (runs synchronously (Claude waits for it); does not cover TaskCreate, TaskUpdate, TaskList, TaskGet); replace its entries with the output of: board claude-hook --print-config`);

    await writeFile(user, JSON.stringify(hookSettings({ node: 'node', cli: 'board.mjs' })));
    out = '';
    expect(await setup(['--check'], { claudeSettingsFiles: files })).toBe(0);
    expect(out).toContain(`Claude Code hook: up to date in ${user}`);
    // No claude-hook entry anywhere: the hook is optional, nothing is said.
    out = '';
    expect(await setup(['--check'], { claudeSettingsFiles: [project] })).toBe(0);
    expect(out).not.toContain('hook');
  });

  it('looks for the hook in the user, project and local settings', () => {
    expect(claudeSettingsPaths({ home: '/h', cwd: '/p' }).map((p) => p.replaceAll('\\', '/'))).toEqual(['/h/.claude/settings.json', '/p/.claude/settings.json', '/p/.claude/settings.local.json']);
  });

  it('follows BOARD_PUBLIC_URL and reports a missing or failing claude CLI', async () => {
    expect(await setup(['--dry-run'], { env: { BOARD_PUBLIC_URL: 'http://127.0.0.1:4000/' } })).toBe(0);
    expect(out).toContain('would run: claude mcp add --transport http --scope user board http://127.0.0.1:4000/api/mcp');
    missing = true;
    out = '';
    expect(await setup(['--dry-run'])).toBe(0);
    expect(out).toContain('Claude Code: would run: claude mcp add');
    out = '';
    expect(await setup([])).toBe(1);
    expect(out).toContain('the claude command was not found');
    missing = false;
    out = '';
    expect(await setup([], { claude: failing })).toBe(1);
    expect(out).toContain('claude mcp add failed: denied');
    out = '';
    expect(await setup(['--remove'], { claude: failingRemove })).toBe(1);
    expect(out).toContain('claude mcp remove failed: nope');
    expect(await setup(['--check', '--remove'])).toBe(2);
  });
});

describe('setup for Claude Desktop', () => {
  it('adds a stdio bridge entry, keeping other servers and a backup', async () => {
    missing = true;
    await (await import('node:fs/promises')).mkdir(path.dirname(desktopFile), { recursive: true });
    await writeFile(desktopFile, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }));
    expect(await setup(['--desktop'])).toBe(0);
    expect(out).toContain('the claude command was not found; skipped');
    const config = JSON.parse(await readFile(desktopFile, 'utf8'));
    expect(config).toEqual({
      theme: 'dark',
      mcpServers: { other: { command: 'x' }, board: { command: NODE, args: [path.join(dir, 'board.mjs'), 'mcp-bridge', '--url', MCP_URL] } },
    });
    expect(JSON.parse(await readFile(`${desktopFile}.bak`, 'utf8')).mcpServers.board).toBeUndefined();
    out = '';
    expect(await setup(['--desktop'])).toBe(0);
    expect(out).toContain('Claude Desktop: already registered');

    // The script it runs does not exist in this temp folder.
    out = '';
    expect(await setup(['--desktop', '--check'])).toBe(1);
    expect(out).toContain('which no longer exists');
    await writeFile(path.join(dir, 'board.mjs'), '');
    out = '';
    await setup(['--desktop', '--check']);
    expect(out).toContain('Claude Desktop: registered in');

    out = '';
    expect(await setup(['--desktop'], { env: { PORT: '4000' } })).toBe(1);
    expect(out).toContain('already has a "board" server; pass --force');
    out = '';
    expect(await setup(['--desktop', '--check'], { env: { PORT: '4000' } })).toBe(1);
    expect(out).toContain('does not relay to http://127.0.0.1:4000/api/mcp');
    out = '';
    expect(await setup(['--desktop', '--dry-run', '--force'], { env: { PORT: '4000' } })).toBe(0);
    expect(out).toContain('would write to');

    out = '';
    expect(await setup(['--desktop', '--remove', '--dry-run'])).toBe(0);
    expect(out).toContain('would remove "board"');
    expect(await setup(['--desktop', '--remove'])).toBe(0);
    expect(JSON.parse(await readFile(desktopFile, 'utf8')).mcpServers).toEqual({ other: { command: 'x' } });
    out = '';
    expect(await setup(['--desktop', '--remove'])).toBe(0);
    expect(out).toContain('Claude Desktop: "board" is not registered, nothing to remove');
    out = '';
    expect(await setup(['--desktop', '--check'])).toBe(1);
    expect(out).toContain('is not in');
  });

  it('creates the config when missing and never touches an invalid or foreign one', async () => {
    missing = true;
    expect(await setup(['--desktop'])).toBe(0);
    expect(JSON.parse(await readFile(desktopFile, 'utf8')).mcpServers.board.args[1]).toBe('mcp-bridge');

    await writeFile(desktopFile, JSON.stringify({ mcpServers: { board: { command: 'npx', args: ['something'] } } }));
    out = '';
    expect(await setup(['--desktop', '--remove'])).toBe(1);
    expect(out).toContain('was not added by board setup; pass --force');
    expect(await setup(['--desktop', '--remove', '--force'])).toBe(0);

    for (const bad of ['{ broken', '[1]', '{"mcpServers": []}']) {
      await writeFile(desktopFile, bad);
      out = '';
      expect(await setup(['--desktop'])).toBe(1);
      expect(out).toMatch(/not valid JSON|does not hold a JSON object|"mcpServers" is not an object/);
      expect(await readFile(desktopFile, 'utf8')).toBe(bad);
    }
    await writeFile(desktopFile, '');
    expect(await setup(['--desktop'])).toBe(0);
  });

  // Windows has no POSIX mode bits to check.
  it.skipIf(process.platform === 'win32')('keeps the config private: its own mode, or owner-only when new', async () => {
    missing = true;
    const { chmod, stat } = await import('node:fs/promises');
    const mode = async (file: string) => (await stat(file)).mode & 0o777;
    expect(await setup(['--desktop'])).toBe(0);
    expect(await mode(desktopFile)).toBe(0o600);

    await writeFile(desktopFile, JSON.stringify({ mcpServers: { other: { command: 'x', env: { API_KEY: 'secret' } } } }));
    await chmod(desktopFile, 0o640);
    expect(await setup(['--desktop'])).toBe(0);
    expect(await mode(desktopFile)).toBe(0o640);
    expect(await mode(`${desktopFile}.bak`)).toBe(0o640);
    expect(await setup(['--desktop', '--remove'])).toBe(0);
    expect(await mode(desktopFile)).toBe(0o640);
  });
});

describe('setup for Claude Desktop through npx', () => {
  it('writes an npx command when the CLI runs from the npx cache, which --check accepts without any file', async () => {
    registered = MCP_URL;
    const cliInCache = path.join(dir, '_npx', '0a1b2c', 'node_modules', 'board-ai', 'board.mjs');
    expect(await setup(['--desktop'], { cli: cliInCache })).toBe(0);
    const entry = JSON.parse(await readFile(desktopFile, 'utf8')).mcpServers.board;
    expect(entry).toEqual({ command: 'npx', args: ['--yes', RELEASE_URL, 'mcp-bridge', '--url', MCP_URL] });
    expect(bridgeUrl(entry)).toBe(MCP_URL);
    out = '';
    // The cached board.mjs does not exist: the npx command does not need it.
    expect(await setup(['--desktop', '--check'], { cli: cliInCache })).toBe(0);
    expect(out).toContain('Claude Desktop: registered in');
    out = '';
    expect(await setup(['--desktop'], { cli: cliInCache })).toBe(0);
    expect(out).toContain('Claude Desktop: already registered');
  });

  it('follows the launcher variable and a pinned release URL', async () => {
    const pinned = 'https://github.com/jmorille/board-ai/releases/download/v1.0.0/board-ai.tgz';
    expect(await setup(['--desktop', '--dry-run'], { env: { BOARD_VIA_NPX: '1', BOARD_RELEASE_URL: pinned } })).toBe(0);
    expect(out).toContain(JSON.stringify({ command: 'npx', args: ['--yes', pinned, 'mcp-bridge', '--url', MCP_URL] }));
  });

  it('reports an entry whose node binary no longer exists', async () => {
    registered = MCP_URL;
    await writeFile(path.join(dir, 'board.mjs'), '');
    const oldNode = path.join(dir, 'old-node', 'node');
    await (await import('node:fs/promises')).mkdir(path.dirname(desktopFile), { recursive: true });
    await writeFile(desktopFile, JSON.stringify({ mcpServers: { board: { command: oldNode, args: [path.join(dir, 'board.mjs'), 'mcp-bridge', '--url', MCP_URL] } } }));
    expect(await setup(['--desktop', '--check'])).toBe(1);
    expect(out).toContain(`Claude Desktop: "board" runs ${oldNode}, which no longer exists`);
  });
});

describe('setup helpers', () => {
  it('finds the Desktop config on each OS', () => {
    expect(desktopConfigPath({ env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, platform: 'win32', home: 'C:\\Users\\me' })).toBe(path.join('C:\\Users\\me\\AppData\\Roaming', 'Claude', 'claude_desktop_config.json'));
    expect(desktopConfigPath({ env: {}, platform: 'win32', home: '/h' })).toBe(path.join('/h', 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'));
    expect(desktopConfigPath({ env: {}, platform: 'darwin', home: '/Users/me' })).toBe(path.join('/Users/me', 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'));
    expect(desktopConfigPath({ env: { XDG_CONFIG_HOME: '/x' }, platform: 'linux', home: '/h' })).toBe(path.join('/x', 'Claude', 'claude_desktop_config.json'));
    expect(desktopConfigPath({ env: {}, platform: 'linux', home: '/h' })).toBe(path.join('/h', '.config', 'Claude', 'claude_desktop_config.json'));
    expect(typeof desktopConfigPath()).toBe('string');
  });

  it('reads the URL of a registration and of a bridge entry', () => {
    expect(registeredUrl('board:\n  URL: http://a/api/mcp\n')).toBe('http://a/api/mcp');
    expect(registeredUrl('nothing')).toBeUndefined();
    expect(bridgeUrl({ args: ['x', 'mcp-bridge', '--url', 'http://a'] })).toBe('http://a');
    expect(bridgeUrl({ args: ['x'] })).toBeUndefined();
    expect(bridgeUrl(undefined)).toBeUndefined();
  });

  it('runs claude with execFile, no shell, from the home folder', async () => {
    const seen: unknown[] = [];
    const exec = (file: string, args: string[], opts: object, cb: (e: unknown, out?: string, err?: string) => void) => {
      seen.push([file, args, (opts as { shell?: unknown }).shell]);
      if (args[0] === 'ok') cb(null, 'out', '');
      else if (args[0] === 'missing') cb(Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
      else cb(Object.assign(new Error('exit'), { code: 2 }), '', 'bad');
    };
    expect(await runClaude(['ok'], { exec, command: 'claude' })).toEqual({ code: 0, stdout: 'out', stderr: '', missing: false });
    expect(await runClaude(['missing'], { exec, command: 'claude' })).toMatchObject({ code: -1, missing: true });
    expect(await runClaude(['fail'], { exec })).toMatchObject({ code: 2, stderr: 'bad', missing: false });
    expect(seen[0]).toEqual(['claude', ['ok'], undefined]);
  });

  it('finds claude.exe behind an npm shim on Windows', () => {
    const files = new Set(['C:\\npm\\claude.cmd', 'C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe']);
    const exists = (f: string) => files.has(f);
    expect(resolveClaude({ platform: 'linux' })).toBe('claude');
    expect(resolveClaude({ platform: 'win32', env: { PATH: 'C:\\other;C:\\npm' }, exists })).toBe('C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe');
    files.add('C:\\other\\claude.exe');
    expect(resolveClaude({ platform: 'win32', env: { Path: 'C:\\other;C:\\npm' }, exists })).toBe('C:\\other\\claude.exe');
    expect(resolveClaude({ platform: 'win32', env: {}, exists })).toBe('claude');
    expect(typeof resolveClaude()).toBe('string');
  });
});