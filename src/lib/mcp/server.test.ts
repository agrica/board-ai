import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ID_PATTERN as Id } from '@/lib/board/schema';
import { freshStore } from '@/test/fresh-store';
import { BOARD_TOOLS } from './server';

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
      'board_apply',
      'board_await_answer',
      'board_changes',
      'board_clear',
      'board_configure',
      'board_delete',
      'board_feedback',
      'board_get',
      'board_history',
      'board_list',
      'board_move_cards',
      'board_patch_cards',
      'board_put_cards',
      'board_remove_cards',
      'board_report',
      'board_restore',
      'board_snapshot',
    ]);
    expect(byName.board_get?.annotations?.readOnlyHint).toBe(true);
    expect(byName.board_delete?.annotations?.destructiveHint).toBe(true);
    expect(byName.board_put_cards?.annotations?.destructiveHint).toBe(true);
    expect(byName.board_put_cards?.annotations?.idempotentHint).toBe(true);
    // append/prepend ops add again when a call is retried.
    expect(byName.board_patch_cards?.annotations?.idempotentHint).toBe(false);
    expect(byName.board_move_cards?.annotations?.destructiveHint).toBe(false);
    expect(byName.board_apply?.annotations?.destructiveHint).toBe(true);
    expect(byName.board_history?.annotations?.readOnlyHint).toBe(true);
    // Every write tool declares its typed result.
    expect(tools.filter((t) => !t.annotations?.readOnlyHint && !t.outputSchema).map((t) => t.name)).toEqual([]);
    expect(byName.board_apply?.inputSchema.required).toContain('board');
    // The instructions name every tool for deferred tool search, and the id rule the schemas no longer repeat.
    expect(Object.keys(byName).toSorted()).toEqual([...BOARD_TOOLS].toSorted());
    const instructions = client.getInstructions() ?? '';
    expect(instructions).toContain('select:' + BOARD_TOOLS.map((n) => 'mcp__board__' + n).join(','));
    expect(instructions).toContain(Id.source);
    expect((await call('board_get', { board: 'Bad Id' })).isError).toBe(true);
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
    expect(text(await call('board_get', { board: 'demo', mode: 'full' }))).toContain('"value":128');
    expect(text(await call('board_list'))).toContain('"id":"demo"');
  });

  it('defaults to the "main" board', async () => {
    await call('board_put_cards', { cards: [{ id: 'a', title: 'A', content: { type: 'alert', status: 'info', message: 'hello' } }] });
    expect((await ctx.store.getBoard('main'))?.cards).toHaveLength(1);
  });

  it('patches a card and reports a patch that breaks its schema', async () => {
    await call('board_put_cards', { board: 'demo', cards: [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }] });
    const ok = await call('board_patch_cards', { board: 'demo', patches: [{ card: 'k', content: { value: 2 }, tone: 'success' }] });
    expect(ok.isError).toBeFalsy();
    expect((await ctx.store.getBoard('demo'))?.cards[0]).toMatchObject({ tone: 'success', content: { value: 2 } });

    const bad = await call('board_patch_cards', { board: 'demo', patches: [{ card: 'k', content: { value: { nested: true } } }] });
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
    const result = await call('board_patch_cards', { board: 'demo', patches: [{ card: 'k', subtitle: null, tone: null, content: { unit: null } }] });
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
    // This client cannot elicit: clear and delete need confirm: true.
    await call('board_clear', { board: 'demo', confirm: true });
    expect((await ctx.store.getBoard('demo'))?.cards).toHaveLength(0);
    expect(text(await call('board_delete', { board: 'demo', confirm: true }))).toContain('deleted');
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

type Structured = ToolResult & { structuredContent?: Record<string, unknown> };
const callS = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as Structured;
const md = (id: string, markdown = id) => ({ id, title: id, content: { type: 'markdown', markdown } });

describe('compact results and board_get', () => {
  it('returns a typed write result: one line, then compact JSON', async () => {
    const result = await callS('board_put_cards', { board: 'demo', cards: [md('a'), md('b')] });
    expect(result.structuredContent).toEqual({ board: 'demo', url: 'http://127.0.0.1:3333/b/demo', version: 1, changed: ['a', 'b'], cardCount: 2 });
    const [line, json, ...rest] = text(result).split('\n');
    expect(line).toBe('2 card(s) saved on "demo". (version 1)');
    expect(JSON.parse(json!)).toEqual(result.structuredContent);
    expect(rest).toEqual([]);
  });

  it('summarizes by default and returns full cards only on request', async () => {
    await call('board_apply', { board: 'demo', title: 'Demo', cards: [md('a', 'secret body'), { ...md('b'), tone: 'warning' }] });
    const summary = text(await call('board_get', { board: 'demo' }));
    expect(summary).not.toContain('secret body');
    expect(JSON.parse(summary.split('\n')[1]!)).toMatchObject({
      title: 'Demo',
      version: 1,
      cards: [
        { id: 'a', type: 'markdown', title: 'a' },
        { id: 'b', type: 'markdown', tone: 'warning' },
      ],
    });
    const some = JSON.parse(text(await call('board_get', { board: 'demo', cards: ['a', 'zz'] })).split('\n')[1]!);
    expect(some.details).toEqual([expect.objectContaining({ id: 'a', content: { type: 'markdown', markdown: 'secret body' } })]);
    expect(some.missing).toEqual(['zz']);
    expect(text(await call('board_get', { board: 'none' }))).toContain('does not exist yet');
  });
});

describe('board_apply', () => {
  it('builds a board in one call and prunes only when asked', async () => {
    const first = await callS('board_apply', { board: 'demo', title: 'Demo', sections: [{ id: 's', title: 'S' }], cards: [md('a'), md('b')] });
    expect(first.structuredContent).toMatchObject({ version: 1, changed: ['a', 'b'], cardCount: 2 });
    const kept = await callS('board_apply', { board: 'demo', cards: [md('c')] });
    expect(kept.structuredContent).toMatchObject({ version: 2, changed: ['c'], cardCount: 3 });
    expect((await ctx.store.getBoard('demo'))?.cards.map((c) => c.id)).toEqual(['c', 'a', 'b']);
    const pruned = await callS('board_apply', { board: 'demo', cards: [md('c')], prune: true, sections: [], confirm: true });
    expect(pruned.structuredContent).toMatchObject({ version: 3, changed: [], removed: ['a', 'b'], cardCount: 1 });
    expect((await call('board_apply', { cards: [] })).isError).toBe(true);
  });
});

describe('expectedVersion', () => {
  it('refuses a write over changes the caller has not seen', async () => {
    await call('board_put_cards', { board: 'demo', cards: [md('a')] });
    const stale = await call('board_put_cards', { board: 'demo', cards: [md('b')], expectedVersion: 0 });
    expect(stale.isError).toBe(true);
    expect(text(stale)).toBe('Board "demo" changed (version 1, you expected 0); read it again with board_get.');
    expect((await call('board_patch_cards', { board: 'demo', patches: [{ card: 'a', title: 'A' }], expectedVersion: 1 })).isError).toBeFalsy();
    expect((await ctx.store.getBoard('demo'))?.cards.map((c) => c.id)).toEqual(['a']);
  });
});

describe('board_patch_cards', () => {
  it('applies field changes and array ops to several cards at once', async () => {
    await call('board_put_cards', {
      board: 'demo',
      cards: [
        { id: 'k', title: 'K', content: { type: 'kpi', value: 1, sparkline: [1, 2] } },
        { id: 'l', title: 'L', content: { type: 'list', items: [{ label: 'a' }] } },
      ],
    });
    const result = await callS('board_patch_cards', {
      board: 'demo',
      patches: [
        { card: 'k', content: { value: 3 }, ops: [{ op: 'append', path: 'sparkline', values: [3], keep: 2 }] },
        { card: 'l', tone: 'success', ops: [{ op: 'upsert', path: 'items', key: 'label', values: [{ label: 'a', meta: 'done' }, { label: 'b' }] }] },
      ],
    });
    expect(result.structuredContent).toMatchObject({ version: 2, changed: ['k', 'l'] });
    const board = await ctx.store.getBoard('demo');
    expect(board?.cards[0]?.content).toEqual({ type: 'kpi', value: 3, sparkline: [2, 3] });
    expect(board?.cards[1]).toMatchObject({ tone: 'success', content: { items: [{ label: 'a', meta: 'done' }, { label: 'b' }] } });
  });

  it('explains a bad op path and rejects unknown fields', async () => {
    await call('board_put_cards', { board: 'demo', cards: [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }] });
    const ok = await call('board_patch_cards', { board: 'demo', patches: [{ card: 'k', ops: [{ op: 'append', path: 'sparkline', values: [5] }] }] });
    expect(ok.isError).toBeFalsy();
    const bad = await call('board_patch_cards', { board: 'demo', patches: [{ card: 'k', ops: [{ op: 'append', path: 'rows', values: [1] }] }] });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toContain('"rows" is not an array field of a kpi card (array fields: sparkline)');
    const typo = await call('board_patch_cards', { board: 'demo', patches: [{ card: 'k', colour: 'red' }] });
    expect(typo.isError).toBe(true);
  });
});

describe('board_history and board_restore', () => {
  it('lists saved versions and restores one', async () => {
    await call('board_put_cards', { board: 'demo', cards: [md('a')] });
    await call('board_put_cards', { board: 'demo', cards: [md('b')] });
    const listed = await callS('board_history', { board: 'demo' });
    expect(listed.structuredContent).toMatchObject({ board: 'demo', versions: [{ version: 1, reason: 'write', cardCount: 1 }] });
    const restored = await callS('board_restore', { board: 'demo', version: 1 });
    expect(restored.structuredContent).toMatchObject({ version: 3, cardCount: 1, removed: ['b'] });
    expect((await ctx.store.getBoard('demo'))?.cards.map((c) => c.id)).toEqual(['a']);
    expect(text(await call('board_history', { board: 'empty' }))).toContain('No saved version');
    expect((await call('board_restore', { board: 'demo', version: 42 })).isError).toBe(true);
  });

  it('keeps a deleted board restorable', async () => {
    await call('board_put_cards', { board: 'demo', cards: [md('a')] });
    const deleted = await callS('board_delete', { board: 'demo', confirm: true });
    expect(deleted.structuredContent).toEqual({ board: 'demo', deleted: true, purged: false });
    expect((await callS('board_delete', { board: 'demo' })).structuredContent).toEqual({ board: 'demo', deleted: false, purged: false });
    await call('board_restore', { board: 'demo', version: 1 });
    expect((await ctx.store.getBoard('demo'))?.cards.map((c) => c.id)).toEqual(['a']);
  });

  it('erases the history of a deleted board when asked to purge', async () => {
    await call('board_put_cards', { board: 'demo', cards: [md('a', 'token')] });
    await call('board_put_cards', { board: 'demo', cards: [md('a', 'clean')] });
    const deleted = await callS('board_delete', { board: 'demo', purge: true, confirm: true });
    expect(deleted.structuredContent).toEqual({ board: 'demo', deleted: true, purged: true });
    expect(text(deleted)).toContain('history was erased');
    expect(text(await call('board_history', { board: 'demo' }))).toContain('No saved version');
    expect((await call('board_restore', { board: 'demo', version: 1 })).isError).toBe(true);
  });

  it('lists the latest 20 versions unless given a limit', async () => {
    for (let i = 0; i < 23; i++) await call('board_put_cards', { board: 'demo', cards: [md('a', String(i))] });
    const listed = (await callS('board_history', { board: 'demo' })).structuredContent as { versions: { version: number }[] };
    expect(listed.versions).toHaveLength(20);
    expect(listed.versions[0]?.version).toBe(22);
    const two = (await callS('board_history', { board: 'demo', limit: 2 })).structuredContent as { versions: { version: number }[] };
    expect(two.versions.map((v) => v.version)).toEqual([22, 21]);
  });
});

describe('unknown arguments', () => {
  it('rejects a misspelled top-level argument instead of dropping it', async () => {
    await call('board_put_cards', { board: 'demo', cards: [md('a')] });
    const typo = await call('board_put_cards', { board: 'demo', cards: [md('b')], expected_version: 0 });
    expect(typo.isError).toBe(true);
    expect(text(typo)).toMatch(/Unrecognized key.*expected_version/s);
    expect((await call('board_clear', { board: 'demo', keep_sections: false })).isError).toBe(true);
    expect((await ctx.store.getBoard('demo'))?.cards.map((c) => c.id)).toEqual(['a']);
  });
});
