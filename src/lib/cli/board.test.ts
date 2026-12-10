import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as cli from '../../../scripts/board.mjs';
import { RELEASE_URL } from '../../../scripts/lib/invocation.mjs';
import { freshStore } from '@/test/fresh-store';

const exec = promisify(execFile);
const CLI = path.resolve('scripts/board.mjs');

/** A Request as Next.js hands it to the route: Node's fetch adds Host on the wire, a bare Request has none. */
function asServed(url: string, init?: RequestInit): Request {
  const headers = new Headers(init?.headers);
  if (!headers.has('host')) headers.set('host', new URL(url).host);
  return new Request(url, { ...init, headers });
}

const reply = (body: unknown, init: ResponseInit = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'content-type': 'application/json', 'mcp-session-id': 's1' }, ...init });
const okReply = (id: number) => reply({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'hi' }, { type: 'image' }], structuredContent: { a: 1 } } });
const down = async () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
const fakeGit = async (args: string[]) => {
  if (args[0] === 'rev-parse') return '/home/me/my-repo\n';
  if (args[0] === 'status') return '# branch.head main\0';
  return 'abc\x1fFirst\x1fMe\x1f2026-01-01T00:00:00Z\n';
};

const opts = () => ({ git: cli.runGit, node: process.execPath, cli: CLI });

let ctx: Awaited<ReturnType<typeof freshStore>>;
let route: typeof import('@/app/api/mcp/route');
let work: string;
let out: string;
let err: string;

beforeEach(async () => {
  ctx = await freshStore();
  route = await import('@/app/api/mcp/route');
  work = path.join(path.dirname(ctx.dir), 'work');
  await mkdir(work);
  out = '';
  err = '';
});
afterEach(async () => {
  await ctx.cleanup();
});

const fetchRoute = async (url: string, init?: RequestInit) => route.POST(asServed(url, init));

/** Runs the CLI against the real route handler, capturing its output. */
function board(argv: string[], over: Record<string, unknown> = {}) {
  return cli.run(argv, {
    fetch: fetchRoute,
    stdout: (t: string) => (out += t),
    stderr: (t: string) => (err += t),
    stdin: async () => '',
    env: {},
    cwd: work,
    ...over,
  });
}

describe('MCP client', () => {
  it('initializes once and calls tools over the SSE-framed responses of the route', async () => {
    const calls: string[] = [];
    const client = cli.createClient({
      url: 'http://127.0.0.1:3333',
      fetch: async (url: string, init: RequestInit) => {
        calls.push(JSON.parse(String(init.body)).method);
        return fetchRoute(url, init);
      },
    });
    expect((await client.callTool('board_list', {})).text).toContain('No board yet');
    await client.callTool('board_list', {});
    expect(calls).toEqual(['initialize', 'notifications/initialized', 'tools/call', 'tools/call']);
  });

  it('reads plain JSON replies, protocol errors and non-JSON failures', async () => {
    const seen: Headers[] = [];
    let next = okReply;
    const fake = async (_url: string, init: RequestInit) => {
      seen.push(new Headers(init.headers));
      const message = JSON.parse(String(init.body));
      if (message.method === 'initialize') return reply({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18' } });
      if (message.id === undefined) return new Response(null, { status: 202 });
      return next(message.id);
    };
    const client = cli.createClient({ url: 'http://x', fetch: fake });
    expect(await client.callTool('t', {})).toEqual({ text: 'hi', structured: { a: 1 } });
    expect(seen[2]?.get('mcp-session-id')).toBe('s1');
    expect(seen[2]?.get('mcp-protocol-version')).toBe('2025-06-18');

    next = (id) => reply({ jsonrpc: '2.0', id, error: { code: -32602, message: 'bad params' } });
    await expect(client.callTool('t', {})).rejects.toThrow('MCP error -32602: bad params');
    next = () => reply('upstream down', { status: 502, headers: { 'content-type': 'text/plain' } });
    await expect(client.callTool('t', {})).rejects.toThrow('The board server answered HTTP 502: upstream down');
    next = () => reply({ jsonrpc: '2.0', id: 999, result: {} });
    await expect(client.callTool('t', {})).rejects.toThrow('without a reply to tools/call');
    next = (id) => reply({ jsonrpc: '2.0', id, result: { isError: true } });
    await expect(client.callTool('t', {})).rejects.toThrow('t failed.');
  });

  it('parses SSE events with multi-line data', () => {
    expect(cli.parseSse('event: message\ndata: {"a":\ndata: 1}\n\n: comment\n\ndata:{"b":2}\r\n\r\n')).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('follows BOARD_PUBLIC_URL, then PORT', () => {
    expect(cli.baseUrl({})).toBe('http://127.0.0.1:3333');
    expect(cli.baseUrl({ PORT: '4000' })).toBe('http://127.0.0.1:4000');
    expect(cli.baseUrl({ BOARD_PUBLIC_URL: 'http://board.local/', PORT: '4000' })).toBe('http://board.local');
  });
});

describe('commands', () => {
  it('puts, patches, appends and reads cards', async () => {
    await writeFile(path.join(work, 'cards.json'), JSON.stringify({ cards: [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }] }));
    expect(await board(['put', 'demo', 'cards.json'])).toBe(0);
    expect(out).toContain('1 card(s) saved on "demo". (version 1)');

    expect(await board(['put', 'demo', '-'], { stdin: async () => JSON.stringify({ id: 'log', title: 'Log', content: { type: 'log', lines: [] } }) })).toBe(0);
    expect(await board(['patch', 'demo', 'k', 'title=Tests', 'span=6', 'tone=success', 'value:=42', 'caption=ok', '--content-json', '{"unit":"tests"}'])).toBe(0);
    expect(await board(['append', 'demo', 'log', 'lines', '[{"text":"a"},{"text":"b"},{"text":"c"}]', '--keep', '2'])).toBe(0);
    expect(await board(['append', 'demo', 'k', 'sparkline', '5'])).toBe(0);

    const saved = await ctx.store.getBoard('demo');
    expect(saved?.cards[0]).toMatchObject({ title: 'Tests', span: 6, tone: 'success', content: { value: 42, caption: 'ok', unit: 'tests', sparkline: [5] } });
    expect(saved?.cards[1]?.content).toEqual({ type: 'log', lines: [{ text: 'b' }, { text: 'c' }] });

    out = '';
    expect(await board(['get', 'demo'])).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ id: 'demo', cards: [{ id: 'k', type: 'kpi' }, { id: 'log' }] });
    out = '';
    expect(await board(['get', 'demo', '--full'])).toBe(0);
    expect(JSON.parse(out).cards[0].content.value).toBe(42);
    out = '';
    expect(await board(['get', 'demo', '--cards=log'])).toBe(0);
    expect(JSON.parse(out).details).toHaveLength(1);
    out = '';
    expect(await board(['get', 'empty'])).toBe(0);
    expect(out).toBe('Board "empty" does not exist yet (version 0).\n');
  });

  it('applies a board file, pruning only on request', async () => {
    await ctx.store.putCards('demo', [{ id: 'old', title: 'Old', content: { type: 'markdown', markdown: 'x' } }]);
    const file = path.join(work, 'board.json');
    await writeFile(file, JSON.stringify({ board: 'ignored', title: 'Démo', cards: [{ id: 'new', title: 'New', content: { type: 'markdown', markdown: 'y' } }] }));
    expect(await board(['apply', 'demo', file])).toBe(0);
    expect((await ctx.store.getBoard('demo'))?.cards.map((c) => c.id)).toEqual(['new', 'old']);
    await writeFile(file, JSON.stringify([{ id: 'new', title: 'New', content: { type: 'markdown', markdown: 'y' } }]));
    expect(await board(['apply', 'demo', file, '--prune', '--expected-version', '2'])).toBe(0);
    expect(await ctx.store.getBoard('demo')).toMatchObject({ title: 'Démo', cards: [{ id: 'new' }] });
    expect(await ctx.store.getBoard('ignored')).toBeNull();
  });

  it('exits non-zero with the board error on stderr', async () => {
    await ctx.store.putCards('demo', [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }]);
    expect(await board(['patch', 'demo', 'ghost', 'title=X'])).toBe(1);
    expect(err).toContain('Card "ghost" is not on board "demo"');
    err = '';
    expect(await board(['patch', 'demo', 'k', 'title=X', '--expected-version', '7'])).toBe(1);
    expect(err).toBe('Board "demo" changed (version 1, you expected 7); read it again with board_get.\n');
    expect(out).toBe('');
  });

  it('rejects bad usage with exit code 2', async () => {
    const usage: [string[], string][] = [
      [['nope'], 'Unknown command "nope"'],
      [['get'], 'Usage: board get'],
      [['put', 'demo'], 'Usage: board put'],
      [['put', 'demo', 'missing.json'], 'Cannot read missing.json: ENOENT'],
      [['put', 'demo', '-'], '- is not valid JSON'],
      [['patch', 'demo', 'k'], 'Nothing to change'],
      [['patch', 'demo', 'k', 'oops'], 'Expected field=text or field:=json, got "oops"'],
      [['patch', 'demo', 'k', 'value:=nope'], 'The value of value is not valid JSON'],
      [['patch', 'demo', 'k', '--content-json', '[1]'], '--content-json must be a JSON object'],
      [['append', 'demo', 'k', 'rows'], 'Usage: board append'],
      [['append', 'demo', 'k', 'rows', '[]', '--keep', '-1'], '--keep must be a whole number (got "-1")'],
      [['apply', 'demo', '-'], '- is not valid JSON'],
      [['get', 'demo', '--keep'], '--keep needs a value'],
      [['get', 'demo', '--full=yes'], '--full takes no value'],
      [['hook', 'remove'], 'Usage: board hook install|uninstall'],
    ];
    for (const [argv, message] of usage) {
      err = '';
      const code = await board(argv);
      expect({ argv, code, err }).toMatchObject({ code: 2, err: expect.stringContaining(message) });
    }
    err = '';
    expect(await board(['apply', 'demo', '-'], { stdin: async () => '{"title":"x"}' })).toBe(2);
    expect(err).toContain('must hold {"cards": [...]}');
  });

  it('prints help, and exits 3 when the server is down', async () => {
    expect(await board([])).toBe(0);
    expect(out).toContain('Usage: board <command>');
    expect(await board(['get', 'demo'], { fetch: down, env: { PORT: '3999' } })).toBe(3);
    expect(err).toBe('Cannot reach the board server at http://127.0.0.1:3999 (ECONNREFUSED). Is it running?\n');
    err = '';
    expect(await board(['get', 'demo'], { fetch: async () => Promise.reject(new Error('aborted')) })).toBe(3);
    expect(err).toContain('(aborted)');
    err = '';
    expect(await board(['git-refresh'], { git: async () => Promise.reject(new Error('plain')) })).toBe(1);
    expect(err).toBe('plain\n');
  });
});

describe('git board', () => {
  const STATUS = [
    '# branch.oid 0123456789abcdef',
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 aaa bbb src/a file.ts',
    '1 A. N... 000000 100644 100644 000 bbb new.ts',
    '2 R. N... 100644 100644 100644 aaa bbb R100 renamed.ts',
    'old.ts',
    'u UU N... 100644 100644 100644 100644 a b c conflict.ts',
    '? notes.txt',
    '! ignored.log',
    '',
  ].join('\0');

  it('parses porcelain v2 status', () => {
    const status = cli.parseStatus(STATUS);
    expect(status).toMatchObject({ branch: 'main', oid: '0123456789abcdef', upstream: 'origin/main', ahead: 2, behind: 1 });
    expect(status.files).toEqual([
      { path: 'src/a file.ts', state: 'Modifié', staged: false },
      { path: 'new.ts', state: 'Ajouté', staged: true },
      { path: 'renamed.ts', state: 'Renommé', staged: true },
      { path: 'conflict.ts', state: 'Conflit', staged: false },
      { path: 'notes.txt', state: 'Non suivi', staged: false },
    ]);
    expect(cli.parseStatus('# branch.ab weird\0')).toMatchObject({ ahead: 0, behind: 0 });
  });

  it('builds the branch, status and commit cards', () => {
    const snap = { name: 'r', top: '/r', ...cli.parseStatus(STATUS), commits: [{ hash: 'abc', subject: 'Init', author: 'Me', date: '2026-01-01T00:00:00Z' }] };
    const [branch, status, commits] = cli.gitCards(snap);
    expect(branch.content).toMatchObject({ value: 'main', caption: '2 en avance · 1 en retard sur origin/main', status: 'warning' });
    expect(status.tone).toBe('error');
    expect(status.content.items[0]).toEqual({ label: 'src/a file.ts', status: 'warning', detail: 'Modifié' });
    expect(status.content.items[1]?.detail).toBe('Ajouté (indexé)');
    expect(commits.content.rows).toEqual([{ hash: 'abc', subject: 'Init', author: 'Me', date: '2026-01-01T00:00:00Z' }]);

    const clean = cli.gitCards({ name: 'r', top: '/r', branch: '(detached)', oid: 'feedface00', ahead: 0, behind: 0, files: [], commits: [{ hash: 'x' }] });
    expect(clean[0].content).toMatchObject({ value: 'détachée (feedfac)', caption: 'Aucune branche distante suivie', status: 'warning' });
    expect(clean[1]).toMatchObject({ tone: 'success', content: { items: [{ status: 'ok' }] } });
    expect(clean[2].content.rows).toEqual([{ hash: 'x', subject: '', author: '', date: '' }]);

    const files = Array.from({ length: 250 }, (_, i) => ({ path: `f${i}`, state: 'Modifié', staged: false }));
    const many = cli.gitCards({ name: 'r', top: '/r', branch: 'dev', ahead: 0, behind: 0, files, commits: [] });
    expect(many[1].tone).toBe('warning');
    expect(many[1].content.items).toHaveLength(200);
    expect(many[1].content.items.at(-1)).toEqual({ label: '… et 51 autres fichiers', status: 'info' });
  });

  it('refreshes the repository board through the tools', async () => {
    expect(await board(['git-refresh', '--board', 'repo'], { git: fakeGit })).toBe(0);
    const saved = await ctx.store.getBoard('repo');
    expect(saved?.title).toBe('Dépôt my-repo');
    expect(saved?.cards.map((c) => c.id)).toEqual(['git-branch', 'git-status', 'git-commits']);
    await ctx.store.configureBoard('repo', { title: 'Mine' });
    expect(await board(['git-refresh'], { git: fakeGit })).toBe(0);
    expect((await ctx.store.getBoard('repo'))?.title).toBe('Mine');
  });
});

describe('git hooks (real git)', () => {
  let repo: string;
  const git = (...args: string[]) => exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo });
  const hook = (name: string) => path.join(repo, '.git', 'hooks', name);

  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), 'board-repo-'));
    await git('init', '-q', '-b', 'main');
    // A developer's global core.hooksPath would otherwise send the hooks elsewhere.
    await git('config', 'core.hooksPath', '.git/hooks');
  });
  afterEach(async () => {
    // Windows: a git process that just exited can hold the folder for a moment (EBUSY); retry for up to ~3 s.
    await rm(repo, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  });

  it('reads a snapshot of a real repository, with and without commits', async () => {
    expect(await cli.gitSnapshot(repo)).toMatchObject({ branch: 'main', commits: [], files: [] });
    await writeFile(path.join(repo, 'a.txt'), 'a');
    await git('add', '.');
    await git('commit', '-q', '-m', 'First commit');
    await writeFile(path.join(repo, 'b.txt'), 'b');
    const snap = await cli.gitSnapshot(repo);
    expect(snap.name).toBe(path.basename(repo));
    expect(snap.commits).toMatchObject([{ subject: 'First commit', author: 'Test' }]);
    expect(snap.files).toEqual([{ path: 'b.txt', state: 'Non suivi', staged: false }]);
    await expect(cli.runGit(['not-a-command'], repo)).rejects.toThrow('git not-a-command failed');
  });

  it('installs, updates and removes its own hooks', async () => {
    expect(await board(['hook', 'install', '--board', 'repo', '--dir', repo], opts())).toBe(0);
    expect(out).toBe('post-commit: installed\npost-merge: installed\npost-checkout: installed\n');
    const text = await readFile(hook('post-commit'), 'utf8');
    expect(text.startsWith(`#!/bin/sh\n${cli.MARK_START}`)).toBe(true);
    expect(text).toContain("git-refresh --board 'repo'");
    expect(text.trimEnd().endsWith('exit 0')).toBe(true);
    // Windows has no execute bit; git there runs any hook file.
    const executable = process.platform === 'win32' || ((await stat(hook('post-commit'))).mode & 0o111) !== 0;
    expect(executable).toBe(true);

    out = '';
    expect(await board(['hook', 'install', '--board', 'other', '--dir', repo], opts())).toBe(0);
    expect(out).toContain('post-commit: updated');
    const updated = await readFile(hook('post-commit'), 'utf8');
    expect(updated.match(/>>> board-ai >>>/g)).toHaveLength(1);
    expect(updated).toContain("--board 'other'");

    out = '';
    expect(await board(['hook', 'uninstall', '--dir', repo], opts())).toBe(0);
    expect(out).toContain('post-commit: removed');
    await expect(stat(hook('post-commit'))).rejects.toThrow('ENOENT');
    out = '';
    expect(await board(['hook', 'uninstall', '--dir', repo], opts())).toBe(0);
    expect(out).toBe('No board-ai hook found.\n');
  });

  it('chains into a shell hook and leaves any other hook alone', async () => {
    await writeFile(hook('post-commit'), '#!/usr/bin/env bash\necho mine\nexit 0\n');
    await writeFile(hook('post-merge'), '#!/usr/bin/env python3\nprint("mine")\n');
    expect(await board(['hook', 'install', '--dir', repo], opts())).toBe(1);
    expect(out).toContain('post-commit: added to the existing hook');
    expect(err).toContain('post-merge: left untouched, it is not a shell script');
    const chained = await readFile(hook('post-commit'), 'utf8');
    // Inserted before the hook's own exit, which would otherwise skip it.
    expect(chained.indexOf(cli.MARK_START)).toBeLessThan(chained.indexOf('echo mine'));
    expect(await readFile(hook('post-merge'), 'utf8')).toBe('#!/usr/bin/env python3\nprint("mine")\n');

    expect(await board(['hook', 'uninstall', '--dir', repo], opts())).toBe(0);
    expect(await readFile(hook('post-commit'), 'utf8')).toBe('#!/usr/bin/env bash\necho mine\nexit 0\n');
    expect(await readFile(hook('post-merge'), 'utf8')).toBe('#!/usr/bin/env python3\nprint("mine")\n');
  });

  it('leaves a hook alone when its board-ai block lost its end line', async () => {
    const broken = `#!/bin/sh\n${cli.MARK_START}\necho half a block\n`;
    await writeFile(hook('post-commit'), broken);
    expect(await board(['hook', 'install', '--dir', repo], opts())).toBe(1);
    expect(err).toContain(`post-commit: left untouched, its board-ai block has no "${cli.MARK_END}" line`);
    expect(await readFile(hook('post-commit'), 'utf8')).toBe(broken);
  });

  it('refuses a board name that is not an id, before touching any hook', async () => {
    expect(await board(['hook', 'install', '--board', 'repo\ntouch pwned', '--dir', repo], opts())).toBe(2);
    expect(err).toContain('Invalid board "repo touch pwned"');
    await expect(stat(hook('post-commit'))).rejects.toThrow('ENOENT');
  });

  it('keeps a line break in the board name out of the hook comment', () => {
    const block = cli.hookBlock({ board: 'a\nrm -rf x', top: '/r', node: '/n', cli: '/c' });
    // The command line keeps the name inside single quotes, where a line break is inert.
    expect(block.split('\n')[1]).toBe('# Refreshes the "a rm -rf x" board after git changes. Remove with: board hook uninstall --dir \'/r\'');
  });

  it('calls npx with the release URL when the CLI runs from the npx cache', () => {
    const npxCli = '/home/me/.npm/_npx/0a1b/node_modules/board-ai/board.mjs';
    const line = cli.hookBlock({ board: 'repo', top: '/r', node: '/n', cli: npxCli, env: {}, npx: '/opt/node/bin/npx' }).split('\n')[2];
    expect(line).toBe(`'/opt/node/bin/npx' '--yes' '${RELEASE_URL}' git-refresh --board 'repo' --dir '/r' >/dev/null 2>&1 || true`);
    // A repo checkout or an unpacked release keeps its absolute paths.
    expect(cli.hookBlock({ board: 'repo', top: '/r', node: '/n', cli: '/c', env: {} }).split('\n')[2]).toBe("'/n' '/c' git-refresh --board 'repo' --dir '/r' >/dev/null 2>&1 || true");
    expect(cli.hookBlock({ board: 'repo', top: '/r', node: '/n', cli: '/c', env: { BOARD_VIA_NPX: '1' }, npx: 'npx' }).split('\n')[2]).toContain(`'npx' '--yes' '${RELEASE_URL}' git-refresh`);
  });

  it('checks that the hooks can still start the CLI', async () => {
    expect(await board(['hook', 'check', '--dir', repo], opts())).toBe(0);
    expect(out).toBe('No board-ai hook found.\n');

    const copy = path.join(repo, 'old-board.mjs');
    await writeFile(copy, '');
    expect(await board(['hook', 'install', '--dir', repo], { ...opts(), cli: copy })).toBe(0);
    out = '';
    expect(await board(['hook', 'check', '--dir', repo], opts())).toBe(0);
    expect(out).toBe('post-commit: ok\npost-merge: ok\npost-checkout: ok\n');
    await rm(copy);
    out = '';
    expect(await board(['hook', 'check', '--dir', repo], opts())).toBe(1);
    expect(err).toContain('post-commit: runs ');
    expect(err).toContain('old-board.mjs, which no longer exists (run: board hook install)');

    // Through npx nothing of ours needs to exist on disk.
    err = '';
    const npxCli = path.join(repo, '_npx', 'abc', 'board.mjs');
    expect(await board(['hook', 'install', '--dir', repo], { ...opts(), cli: npxCli, npx: 'npx' })).toBe(0);
    expect(await readFile(hook('post-commit'), 'utf8')).toContain(`'npx' '--yes' '${RELEASE_URL}' git-refresh`);
    out = '';
    expect(await board(['hook', 'check', '--dir', repo], opts())).toBe(0);
    expect(out).toContain('post-commit: ok');
    expect(err).toBe('');

    await writeFile(hook('post-merge'), `#!/bin/sh\n${cli.MARK_START}\n${cli.MARK_END}\n`);
    expect(await board(['hook', 'check', '--dir', repo], opts())).toBe(1);
    expect(err).toContain('post-merge: the board-ai block has no git-refresh command');
  });

  it('needs --allow-worktree-hooks for a core.hooksPath inside the work tree', async () => {
    await git('config', 'core.hooksPath', '.githooks');
    await mkdir(path.join(repo, '.githooks'));
    const tracked = path.join(repo, '.githooks', 'post-commit');
    expect(await board(['hook', 'install', '--dir', repo], opts())).toBe(1);
    expect(err).toContain('--allow-worktree-hooks');
    await expect(stat(tracked)).rejects.toThrow('ENOENT');

    expect(await board(['hook', 'install', '--dir', repo, '--allow-worktree-hooks'], opts())).toBe(0);
    expect(await readFile(tracked, 'utf8')).toContain(cli.MARK_START);
    err = '';
    expect(await board(['hook', 'uninstall', '--dir', repo], opts())).toBe(1);
    expect(err).toContain('--allow-worktree-hooks');
    expect(await board(['hook', 'uninstall', '--dir', repo, '--allow-worktree-hooks'], opts())).toBe(0);
    await expect(stat(tracked)).rejects.toThrow('ENOENT');
  });

  it('never writes through a hook that is a symbolic link', async (test) => {
    const target = path.join(repo, 'shared-hook');
    await writeFile(target, '#!/bin/sh\necho shared\n');
    try {
      await symlink(target, hook('post-commit'));
    } catch {
      // Windows needs developer mode or admin rights to create one.
      test.skip();
    }
    expect(await board(['hook', 'install', '--dir', repo], opts())).toBe(1);
    expect(err).toContain('post-commit: left untouched, it is a symbolic link');
    expect(await readFile(target, 'utf8')).toBe('#!/bin/sh\necho shared\n');
    expect(await board(['hook', 'uninstall', '--dir', repo], opts())).toBe(0);
    expect(await readFile(target, 'utf8')).toBe('#!/bin/sh\necho shared\n');
  });

  it('never fails a commit when the server is down', async () => {
    await cli.installHooks({ dir: repo, board: 'repo', node: process.execPath, cli: CLI });
    await writeFile(path.join(repo, 'a.txt'), 'a');
    await git('add', '.');
    // Port 9 (discard) is closed on a dev machine: the refresh fails fast and the hook still succeeds.
    const commit = await exec('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'x'], { cwd: repo, env: { ...process.env, PORT: '9', BOARD_PUBLIC_URL: '' } });
    expect(commit.stderr).toBe('');
    expect((await git('log', '--format=%s')).stdout.trim()).toBe('x');
  });
});
