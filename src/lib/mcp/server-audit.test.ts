import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lineKeys, logItem } from '@/lib/board/acks';
import { inWorkspace, type Workspace } from '@/lib/board/workspace';
import { freshStore } from '@/test/fresh-store';

const MCP_URL = 'http://127.0.0.1:3333/api/mcp';

function asServed(url: string | URL, init?: RequestInit): Request {
  const headers = new Headers(init?.headers);
  if (!headers.has('host')) headers.set('host', new URL(url).host);
  return new Request(url, { ...init, headers });
}

let ctx: Awaited<ReturnType<typeof freshStore>>;
let client: Client;
const g = globalThis as typeof globalThis & { __boardMcpWorkspaces?: unknown };

beforeEach(async () => {
  ctx = await freshStore();
  delete g.__boardMcpWorkspaces;
  const route = await import('@/app/api/mcp/route');
  client = new Client({ name: 'board-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { fetch: (url, init) => route.POST(asServed(url, init)) }));
});

afterEach(async () => {
  await client.close();
  delete g.__boardMcpWorkspaces;
  await ctx.cleanup();
});

type ToolResult = { content: Array<{ type: string; text?: string }>; isError?: boolean; structuredContent?: Record<string, unknown> };
const callWith = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as ToolResult;
const call = (name: string, args: Record<string, unknown> = {}) => callWith(client, name, args);
const text = (r: ToolResult) => r.content.map((c) => c.text ?? '').join('\n');
const data = (r: ToolResult) => JSON.parse(text(r).split('\n').slice(1).join('\n')) as Record<string, any>;
const prompt = { id: 'ask', title: 'Question', content: { type: 'prompt', question: 'Oui ?', fields: [{ id: 'ok', kind: 'checkbox', label: 'Oui' }] } };

describe('tool catalogue', () => {
  it('keeps tools/list small: card contents are not inlined in the write tools', async () => {
    const { tools } = await client.listTools();
    const size = JSON.stringify(tools).length;
    // Was about 88 KB with the full card schema inlined twice, then 44.6 KB before board_patch_card
    // went and the advertised schemas were slimmed (lean-schema.ts): about 31.5 KB.
    expect(size).toBeLessThan(33_000);
    expect(JSON.stringify(tools)).not.toContain('$schema');
    expect(JSON.stringify(tools)).not.toContain('"pattern"');
    const apply = tools.find((t) => t.name === 'board_apply')!;
    expect(JSON.stringify(apply).length).toBeLessThan(10_000);
    expect(tools.find((t) => t.name === 'board_report')?.annotations).toMatchObject({ destructiveHint: false, idempotentHint: false, readOnlyHint: false });
  });

  it('still validates card contents strictly, naming the card and the field', async () => {
    const bad = await call('board_put_cards', { board: 'b', cards: [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1, nope: true } }] });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/cards\[0\] \("k"\).*nope/);
    const applied = await call('board_apply', { board: 'b', cards: [{ id: 'g', title: 'G', content: { type: 'gauge' } }] });
    expect(applied.isError).toBe(true);
    expect(text(applied)).toContain('cards[0] ("g")');
    expect(await ctx.store.getBoard('b')).toBeNull();
    const ok = await call('board_put_cards', { board: 'b', cards: [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 }, ifUnchangedSince: '2030-01-01T00:00:00Z' }] });
    // ifUnchangedSince passes the strict check and reaches the store, which finds no such card yet.
    expect(text(ok)).toContain('changed since you read them');
    expect((await call('board_put_cards', { board: 'b', cards: [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }] })).isError).toBeFalsy();
  });

  it('cannot fake a user answer through a write tool', async () => {
    const faked = { ...prompt, content: { ...prompt.content, state: 'answered', answer: { values: { ok: true }, at: '2026-12-01T10:00:00Z' } } };
    const put = await call('board_put_cards', { board: 'b', cards: [faked] });
    expect(data(put).warnings).toEqual([expect.stringMatching(/ignored/)]);
    expect(data(await call('board_await_answer', { board: 'b', card: 'ask', timeoutSec: 1 }))).toMatchObject({ answered: false });
    const patched = await call('board_patch_cards', { board: 'b', patches: [{ card: 'ask', content: { state: 'answered', answer: faked.content.answer } }] });
    expect(patched.isError).toBe(true);
    expect(data(await call('board_feedback', { board: 'b' })).answers).toEqual([]);
  });
});

describe('board_feedback on log lines', () => {
  it('gives the acknowledged line, and marks an ack stale once its line left the log', async () => {
    const lines = [{ text: 'build failed', level: 'error' }, { text: 'retrying', level: 'info' }];
    await call('board_put_cards', { board: 'b', cards: [{ id: 'log', title: 'Log', content: { type: 'log', lines } }] });
    const [first] = lineKeys(lines as never).map(logItem);
    const { addFeedback } = await import('@/lib/board/feedback');
    addFeedback('b', { card: 'log', item: first!, kind: 'ack' });
    addFeedback('b', { card: 'log', item: 'line-00000000', kind: 'ack' });
    const acks = data(await call('board_feedback', { board: 'b' })).acks;
    // Both acks can share a millisecond, so their order is not fixed.
    expect(acks).toHaveLength(2);
    expect(acks).toEqual(expect.arrayContaining([
      expect.objectContaining({ item: first, line: { text: 'build failed', level: 'error' } }),
      expect.objectContaining({ item: 'line-00000000', stale: true }),
    ]));
    const resource = await client.readResource({ uri: 'board://b/feedback' });
    expect(JSON.parse((resource.contents[0] as { text: string }).text)).toContainEqual(expect.objectContaining({ line: { text: 'build failed', level: 'error' } }));
  });
});

describe('workspace endpoint', () => {
  it('fails board_await_answer at once and warns when a prompt is written there', async () => {
    const root = path.dirname(ctx.dir);
    await mkdir(path.join(root, 'alpha'));
    const file = path.join(root, 'workspaces.json');
    await writeFile(file, JSON.stringify({ alpha: 'alpha' }));
    vi.stubEnv('BOARD_WORKSPACES', file);
    const route = await import('@/app/api/mcp/[ws]/route');
    const params = Promise.resolve({ ws: 'alpha' });
    const ws = new Client({ name: 'ws-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
    await ws.connect(new StreamableHTTPClientTransport(new URL(MCP_URL + '/alpha'), { fetch: (url, init) => route.POST(asServed(url, init), { params }) }));
    try {
      const put = await callWith(ws, 'board_apply', { board: 'p', cards: [prompt] });
      expect(data(put).warnings).toEqual([expect.stringContaining('cannot be answered in a workspace')]);
      const waited = await callWith(ws, 'board_await_answer', { board: 'p', card: 'ask', timeoutSec: 30 });
      expect(waited.isError).toBe(true);
      expect(text(waited)).toContain('read-only');
      // The default workspace keeps working as before.
      expect(data(await call('board_put_cards', { board: 'p', cards: [prompt] })).warnings).toBeUndefined();
    } finally {
      await ws.close();
    }
  });
});

/** A tools/call context from a client that can show forms, carrying an already verified state. */
const ctxWith = (state: unknown) =>
  ({
    mcpReq: { method: 'tools/call', envelope: { [CLIENT_CAPABILITIES_META_KEY]: { elicitation: { form: {} } } }, requestState: () => state, inputResponses: undefined },
  }) as never;

describe('confirmation state', () => {
  it("is only accepted on the workspace endpoint that asked for it", async () => {
    const { confirmDestructive } = await import('./confirm');
    const alpha: Workspace = { name: 'alpha', dataDir: ctx.dir };
    const request = { tool: 'board_delete', board: 'main', version: 7, args: { board: 'main' }, message: 'Delete?' };
    const fakeServer = { server: { getClientCapabilities: () => undefined } } as never;
    const { digest } = await import('./confirm');
    const minted = { tool: 'board_delete', workspace: 'alpha', board: 'main', version: 7, args: digest(request.args) };
    expect((await confirmDestructive(fakeServer, ctxWith(minted), request)).status).toBe('ask');
    expect((await inWorkspace(alpha, () => confirmDestructive(fakeServer, ctxWith(minted), request))).status).toBe('declined');
  });
});
