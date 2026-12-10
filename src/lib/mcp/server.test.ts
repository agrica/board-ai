import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ID_PATTERN as Id } from '@/lib/board/schema';
import { freshStore } from '@/test/fresh-store';

const MCP_URL = 'http://127.0.0.1:3333/api/mcp';

/** A Request as Next.js hands it to the route: Node's fetch adds Host on the wire, a bare Request has none. */
function asServed(url: string | URL, init?: RequestInit): Request {
  const headers = new Headers(init?.headers);
  if (!headers.has('host')) headers.set('host', new URL(url).host);
  return new Request(url, { ...init, headers });
}

let ctx: Awaited<ReturnType<typeof freshStore>>;
let client: Client;
let route: typeof import('@/app/api/mcp/route');

beforeEach(async () => {
  ctx = await freshStore();
  route = await import('@/app/api/mcp/route');
  client = new Client({ name: 'board-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: (url, init) => route.POST(asServed(url, init)),
    }),
  );
});

afterEach(async () => {
  await client.close();
  await ctx.cleanup();
});

type ToolResult = { content: Array<{ type: string; text?: string }>; isError?: boolean };
const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult;
const text = (r: ToolResult) => r.content.map((c) => c.text ?? '').join('\n');

describe('MCP endpoint', () => {
  it('refuses requests addressed to a non-loopback host', async () => {
    const response = await route.POST(asServed('http://evil.example/api/mcp', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }));
    expect(response.status).toBe(403);
  });

  it('refuses requests sent from a foreign web page', async () => {
    const response = await route.POST(asServed(MCP_URL, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', origin: 'https://evil.example' } }));
    expect(response.status).toBe(403);
  });

  it('lists the board tools with their safety annotations', async () => {
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(Object.keys(byName).toSorted()).toEqual([
      'board_clear',
      'board_configure',
      'board_delete',
      'board_get',
      'board_list',
      'board_move_cards',
      'board_patch_card',
      'board_put_cards',
      'board_remove_cards',
    ]);
    expect(byName.board_get?.annotations?.readOnlyHint).toBe(true);
    expect(byName.board_delete?.annotations?.destructiveHint).toBe(true);
    expect(byName.board_put_cards?.annotations?.destructiveHint).toBe(false);
  });

  it('serves the board-display skill with verified files', async () => {
    const skills = new SkillsClient(client);
    const { skills: entries } = await skills.list();
    const entry = entries.find((e) => e.frontmatter.name === 'board-display');
    expect(entry).toBeDefined();
    const manifest = await skills.read(entry!);
    expect(manifest.verified).toBe(true);
    expect(manifest.body).toContain('board_put_cards');
    // One frontmatter, and the id rule quoted exactly as the schema enforces it.
    expect(manifest.body?.match(/^name: /gm) ?? []).toHaveLength(0);
    expect(manifest.body).toContain(`\`${Id.source}\``);
    const reference = await skills.read(entry!, 'references/card-types.md');
    expect(reference.text).toContain('## kpi');
  });
});

describe('board tools', () => {
  it('builds a board and reads it back', async () => {
    const configured = await call('board_configure', { board: 'demo', title: 'Demo', sections: [{ id: 'top', title: 'Top' }] });
    expect(configured.isError).toBeFalsy();
    expect(text(configured)).toContain('http://127.0.0.1:3333/b/demo');

    const put = await call('board_put_cards', {
      board: 'demo',
      cards: [
        { id: 'tests', title: 'Tests', section: 'top', span: 3, content: { type: 'kpi', value: 128, unit: 'tests' } },
        { id: 'notes', title: 'Notes', content: { type: 'markdown', markdown: '# Hi' } },
      ],
    });
    expect(text(put)).toContain('2 card(s) saved');

    const board = await ctx.store.getBoard('demo');
    expect(board?.cards.map((c) => c.id)).toEqual(['tests', 'notes']);
    expect(text(await call('board_get', { board: 'demo' }))).toContain('"value": 128');
    expect(text(await call('board_list'))).toContain('"id": "demo"');
  });

  it('defaults to the "main" board', async () => {
    await call('board_put_cards', { cards: [{ id: 'a', title: 'A', content: { type: 'alert', status: 'info', message: 'hello' } }] });
    expect((await ctx.store.getBoard('main'))?.cards).toHaveLength(1);
  });

  it('patches a card and reports a patch that breaks its schema', async () => {
    await call('board_put_cards', { board: 'demo', cards: [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }] });
    const ok = await call('board_patch_card', { board: 'demo', card: 'k', content: { value: 2 }, tone: 'success' });
    expect(ok.isError).toBeFalsy();
    expect((await ctx.store.getBoard('demo'))?.cards[0]).toMatchObject({ tone: 'success', content: { value: 2 } });

    const bad = await call('board_patch_card', { board: 'demo', card: 'k', content: { value: { nested: true } } });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('Card "k" (kpi): value');
    expect((await ctx.store.getBoard('demo'))?.cards[0]).toMatchObject({ content: { value: 2 } });
  });

  it('turns expected failures into readable tool errors', async () => {
    const unknownSection = await call('board_put_cards', { board: 'demo', cards: [{ id: 'a', title: 'A', section: 'nope', content: { type: 'markdown', markdown: 'x' } }] });
    expect(unknownSection.isError).toBe(true);
    expect(text(unknownSection)).toContain('unknown section "nope"');

    const invalid = await call('board_put_cards', { board: 'demo', cards: [{ id: 'Bad Id', title: 'A', content: { type: 'markdown', markdown: 'x' } }] });
    expect(invalid.isError).toBe(true);

    const typo = await call('board_put_cards', { board: 'demo', cards: [{ id: 'a', title: 'A', colour: 'red', content: { type: 'markdown', markdown: 'x' } }] });
    expect(typo.isError).toBe(true);
    expect(text(typo)).toContain('colour');
  });

  it('requires the board id on tools that remove data', async () => {
    await call('board_put_cards', { cards: [{ id: 'a', title: 'A', content: { type: 'markdown', markdown: 'x' } }] });
    expect((await call('board_clear', {})).isError).toBe(true);
    expect((await call('board_remove_cards', { cards: ['a'] })).isError).toBe(true);
    expect((await ctx.store.getBoard('main'))?.cards).toHaveLength(1);
  });

  it('clears optional card fields with null', async () => {
    await call('board_put_cards', { board: 'demo', cards: [{ id: 'k', title: 'K', subtitle: 'old', tone: 'error', content: { type: 'kpi', value: 1, unit: '%' } }] });
    const result = await call('board_patch_card', { board: 'demo', card: 'k', subtitle: null, tone: null, content: { unit: null } });
    expect(result.isError).toBeFalsy();
    const card = (await ctx.store.getBoard('demo'))?.cards[0];
    expect(card?.subtitle).toBeUndefined();
    expect(card?.tone).toBeUndefined();
    expect(card?.content).toEqual({ type: 'kpi', value: 1 });
  });

  it('moves, removes, clears and deletes', async () => {
    await call('board_put_cards', {
      board: 'demo',
      cards: ['a', 'b', 'c'].map((id) => ({ id, title: id, content: { type: 'markdown', markdown: id } })),
    });
    await call('board_move_cards', { board: 'demo', order: ['c'] });
    expect((await ctx.store.getBoard('demo'))?.cards.map((c) => c.id)).toEqual(['c', 'a', 'b']);
    expect(text(await call('board_remove_cards', { board: 'demo', cards: ['a', 'zz'] }))).toContain('Not found: zz');
    await call('board_clear', { board: 'demo' });
    expect((await ctx.store.getBoard('demo'))?.cards).toHaveLength(0);
    expect(text(await call('board_delete', { board: 'demo' }))).toContain('deleted');
    expect(await ctx.store.getBoard('demo')).toBeNull();
  });

  it('exposes each board as a board:// resource', async () => {
    await call('board_configure', { board: 'demo', title: 'Demo' });
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain('board://demo');
    const read = await client.readResource({ uri: 'board://demo' });
    const first = read.contents[0] as { text?: string };
    expect(JSON.parse(first.text ?? '{}')).toMatchObject({ id: 'demo', title: 'Demo' });
    await expect(client.readResource({ uri: 'board://missing' })).rejects.toThrow(/not found/i);
  });
});
