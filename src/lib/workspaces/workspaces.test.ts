import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inWorkspace, workspaceKey, workspacePrefix, type Workspace } from '@/lib/board/workspace';
import { freshStore } from '@/test/fresh-store';

let ctx: Awaited<ReturnType<typeof freshStore>>;
let alpha: Workspace;
let file: string;
const g = globalThis as typeof globalThis & { __boardMcpWorkspaces?: unknown };

beforeEach(async () => {
  ctx = await freshStore();
  delete g.__boardMcpWorkspaces;
  const root = path.dirname(ctx.dir);
  alpha = { name: 'alpha', dataDir: path.join(root, 'alpha') };
  await mkdir(alpha.dataDir);
  file = path.join(root, 'workspaces.json');
  await writeFile(file, JSON.stringify({ alpha: 'alpha', beta: path.join(root, 'beta') }));
  vi.stubEnv('BOARD_WORKSPACES', file);
});
afterEach(async () => {
  delete g.__boardMcpWorkspaces;
  await ctx.cleanup();
});

describe('workspace context', () => {
  it('keys and prefixes by workspace', () => {
    expect(workspaceKey('x')).toBe('x');
    expect(workspacePrefix()).toBe('');
    inWorkspace(alpha, () => {
      expect(workspaceKey('x')).toBe('alpha/x');
      expect(workspacePrefix()).toBe('/w/alpha');
      expect(inWorkspace(undefined, () => workspaceKey('x'))).toBe('x');
    });
  });
});

describe('workspaces.json', () => {
  it('lists declared workspaces, folders relative to the file', async () => {
    const { listWorkspaces, findWorkspace } = await import('./config');
    expect(listWorkspaces().map((w) => w.name)).toEqual(['alpha', 'beta']);
    expect(findWorkspace('alpha')?.dataDir).toBe(alpha.dataDir);
    expect(findWorkspace('nope')).toBeUndefined();
    expect(listWorkspaces(path.join(path.dirname(file), 'none.json'))).toEqual([]);
  });

  it('refuses bad names and overlapping folders, and ignores a broken file', async () => {
    const { parseWorkspaces, listWorkspaces } = await import('./config');
    const f = path.resolve('/cfg/workspaces.json');
    expect(() => parseWorkspaces({ 'Bad Name': 'x' }, f, path.resolve('/data/boards'))).toThrow(/a-z/);
    expect(() => parseWorkspaces(Object.fromEntries(Array.from({ length: 21 }, (_, i) => ['w' + i, '/w/' + i])), f, path.resolve('/data/boards'))).toThrow(/at most 20/);
    expect(() => parseWorkspaces({ default: 'x' }, f, path.resolve('/data/boards'))).toThrow(/reserved/);
    expect(() => parseWorkspaces({ a: '/data/boards' }, f, path.resolve('/data/boards'))).toThrow(/overlaps the default/);
    expect(() => parseWorkspaces({ a: '/data' }, f, path.resolve('/data/boards'))).toThrow(/overlaps/);
    expect(() => parseWorkspaces({ a: '/w/a', c: '/w/a/sub' }, f, path.resolve('/data/boards'))).toThrow(/overlaps workspace "a"/);
    expect(parseWorkspaces({ a: 'rel' }, f, path.resolve('/data/boards'))).toEqual([{ name: 'a', dataDir: path.resolve('/cfg/rel') }]);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await writeFile(file, '{ nope');
    expect(listWorkspaces()).toEqual([]);
    expect(error).toHaveBeenCalledWith('[board] workspaces ignored:', expect.any(String));
  });
});

describe('store, history and feedback per workspace', () => {
  it('keeps a workspace board in its own folder, cache, history and acks', async () => {
    const { store } = ctx;
    await inWorkspace(alpha, () => store.applyBoard('x', { title: 'Alpha X', cards: [{ id: 'a', title: 'A', content: { type: 'alert', status: 'error', message: 'm' } }] }));
    await store.applyBoard('x', { title: 'Default X', cards: [] });
    expect(existsSync(path.join(alpha.dataDir, 'x.json'))).toBe(true);
    expect(JSON.parse(await readFile(path.join(ctx.dir, 'x.json'), 'utf8')).title).toBe('Default X');
    expect((await store.getBoard('x'))?.title).toBe('Default X');
    expect((await inWorkspace(alpha, () => store.getBoard('x')))?.title).toBe('Alpha X');
    expect((await inWorkspace(alpha, () => store.listBoards())).map((b) => b.id)).toEqual(['x']);

    await inWorkspace(alpha, () => store.configureBoard('x', { title: 'Alpha X2' }));
    const history = await inWorkspace(alpha, () => store.boardHistory('x'));
    expect(history.map((h) => h.title)).toContain('Alpha X');
    expect((await store.boardHistory('x')).map((h) => h.title)).not.toContain('Alpha X');

    const { addFeedback, listFeedback } = await import('@/lib/board/feedback');
    inWorkspace(alpha, () => addFeedback('x', { card: 'a', kind: 'ack' }));
    expect(inWorkspace(alpha, () => listFeedback('x'))).toHaveLength(1);
    expect(listFeedback('x')).toHaveLength(0);
  });

  it('watches the workspace folder for hand edits', async () => {
    const { store } = ctx;
    await inWorkspace(alpha, () => store.applyBoard('h', { title: 'Before', cards: [] }));
    const seen = new Promise<string | undefined>((resolve) => {
      const off = inWorkspace(alpha, () => store.subscribe('h', (board) => {
        off();
        resolve(board?.title);
      }));
    });
    const raw = JSON.parse(await readFile(path.join(alpha.dataDir, 'h.json'), 'utf8'));
    await writeFile(path.join(alpha.dataDir, 'h.json'), JSON.stringify({ ...raw, title: 'After' }));
    expect(await seen).toBe('After');
  });
});

function asServed(url: string | URL, init?: RequestInit): Request {
  const headers = new Headers(init?.headers);
  if (!headers.has('host')) headers.set('host', new URL(url).host);
  return new Request(url, { ...init, headers });
}

describe('/api/mcp/<workspace>', () => {
  it('scopes every tool to the workspace and hands out workspace URLs', async () => {
    const route = await import('@/app/api/mcp/[ws]/route');
    const params = Promise.resolve({ ws: 'alpha' });
    const client = new Client({ name: 'ws-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:3333/api/mcp/alpha'), { fetch: (url, init) => route.POST(asServed(url, init), { params }) }));
    const result = (await client.callTool({ name: 'board_apply', arguments: { board: 'w1', title: 'Dans alpha', cards: [] } })) as { content: { text?: string }[] };
    expect(result.content.map((c) => c.text).join('')).toContain('/w/alpha/b/w1');
    expect(existsSync(path.join(alpha.dataDir, 'w1.json'))).toBe(true);
    expect(existsSync(path.join(ctx.dir, 'w1.json'))).toBe(false);
    const list = (await client.callTool({ name: 'board_list', arguments: {} })) as { content: { text?: string }[] };
    expect(list.content.map((c) => c.text).join('')).toContain('w1');
    await client.close();
  });

  it('refuses unknown workspaces and foreign hosts', async () => {
    const route = await import('@/app/api/mcp/[ws]/route');
    const unknown = await route.POST(asServed('http://127.0.0.1:3333/api/mcp/nope', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }), { params: Promise.resolve({ ws: 'nope' }) });
    expect(unknown.status).toBe(404);
    expect(JSON.stringify(await unknown.json())).toContain('workspaces.json');
    const evil = await route.POST(asServed('http://evil.example/api/mcp/alpha', { method: 'POST', body: '{}' }), { params: Promise.resolve({ ws: 'alpha' }) });
    expect(evil.status).toBe(403);
  });
});

describe('workspace pages', () => {
  it('lists, shows and streams workspace boards read-only', async () => {
    await inWorkspace(alpha, () => ctx.store.applyBoard('p', { title: 'Page alpha', cards: [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }] }));
    const { workspaceBoardEvents, workspaceBoardPage, workspaceHome, workspaceNames } = await import('./pages');
    expect(workspaceNames()).toEqual(['alpha', 'beta']);
    const home = await (await workspaceHome('alpha')).text();
    expect(home).toContain('href="/w/alpha/b/p"');
    expect(home).toContain('/api/mcp/alpha');
    expect(await (await workspaceHome('beta')).text()).toContain('Aucun tableau');
    expect((await workspaceHome('nope')).status).toBe(404);

    const request = new Request('http://127.0.0.1:3333/w/alpha/b/p', { headers: { 'x-nonce': 'n0nce' } });
    const page = await workspaceBoardPage(request, 'alpha', 'p');
    const html = await page.text();
    expect(html).toContain('Page alpha');
    expect(html).toContain('<script nonce="n0nce">');
    expect(html).toContain('/w/alpha/b/p/events');
    expect(html).toContain('Espace « alpha », lecture seule');
    expect((await workspaceBoardPage(request, 'alpha', 'missing')).status).toBe(404);
    expect((await workspaceBoardPage(request, 'alpha', 'Bad Id')).status).toBe(404);
    expect((await workspaceBoardPage(request, 'nope', 'p')).status).toBe(404);
    expect((await workspaceBoardPage(new Request('http://127.0.0.1:3333/w/alpha/b/p'), 'alpha', 'p')).status).toBe(200);

    const controller = new AbortController();
    const events = await workspaceBoardEvents(new Request('http://127.0.0.1:3333/w/alpha/b/p/events', { signal: controller.signal }), 'alpha', 'p');
    expect(events.headers.get('content-type')).toContain('text/event-stream');
    const reader = events.body!.getReader();
    const decoder = new TextDecoder();
    await inWorkspace(alpha, () => ctx.store.patchCard('p', 'k', { content: { type: 'kpi', value: 2 } }));
    let seen = '';
    while (!seen.includes('event: change')) seen += decoder.decode((await reader.read()).value);
    controller.abort();
    await reader.cancel();
    // Unsubscribing runs outside the workspace context: it must still remove the workspace listener.
    await vi.waitFor(() => expect(inWorkspace(alpha, () => ctx.store.listenerCount('p'))).toBe(0));
    expect((await workspaceBoardEvents(request, 'nope', 'p')).status).toBe(404);
  });

  it('answers 409 for a broken board file', async () => {
    await writeFile(path.join(alpha.dataDir, 'broken.json'), '{ nope');
    const { workspaceBoardPage } = await import('./pages');
    expect((await workspaceBoardPage(new Request('http://127.0.0.1:3333/w/alpha/b/broken'), 'alpha', 'broken')).status).toBe(409);
  });
});
