import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { McpHttpHandler } from '@modelcontextprotocol/server';
import { freshStore } from '@/test/fresh-store';

const MCP_URL = 'http://127.0.0.1:3333/api/mcp';

function asServed(url: string | URL, init?: RequestInit): Request {
  const headers = new Headers(init?.headers);
  if (!headers.has('host')) headers.set('host', new URL(url).host);
  return new Request(url, { ...init, headers });
}

let ctx: Awaited<ReturnType<typeof freshStore>>;
let route: typeof import('@/app/api/mcp/route');
const clients: Client[] = [];

type Elicit = (params: { message: string }) => { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, string | number | boolean | string[]> };

/** A client of the route; with `elicit`, it declares elicitation and answers forms with it. */
async function connect(elicit?: Elicit): Promise<Client> {
  const client = new Client({ name: 'board-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' }, ...(elicit && { capabilities: { elicitation: { form: {} } } }) });
  if (elicit) client.setRequestHandler('elicitation/create', async (request) => elicit(request.params as { message: string }));
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { fetch: (url, init) => route.POST(asServed(url, init)) }));
  clients.push(client);
  return client;
}

let client: Client;
beforeEach(async () => {
  ctx = await freshStore();
  route = await import('@/app/api/mcp/route');
  client = await connect();
});

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await ctx.cleanup();
});

type ToolResult = { content: Array<{ type: string; text?: string }>; isError?: boolean; structuredContent?: Record<string, unknown> };
const callWith = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as ToolResult;
const call = (name: string, args: Record<string, unknown> = {}) => callWith(client, name, args);
const text = (r: ToolResult) => r.content.map((c) => c.text ?? '').join('\n');
/** The JSON line after the headline of a result. */
const data = (r: ToolResult) => JSON.parse(text(r).split('\n').slice(1).join('\n')) as Record<string, any>;

const kpi = (id: string, value: number, extra: Record<string, unknown> = {}) => ({ id, title: id.toUpperCase(), ...extra, content: { type: 'kpi' as const, value } });
const prompt = (id = 'ask') => ({
  id,
  title: 'Question',
  content: { type: 'prompt', question: 'Which one?', fields: [{ id: 'pick', kind: 'choice', label: 'Pick', options: ['a', 'b'], required: true }] },
});

describe('board_changes', () => {
  it('summarizes added, modified and removed cards since a version', async () => {
    await call('board_apply', { board: 'b', title: 'B', cards: [kpi('a', 1), kpi('b', 2)] });
    await call('board_patch_cards', { board: 'b', patches: [{ card: 'a', tone: 'warning', content: { value: 5 } }] });
    await call('board_remove_cards', { board: 'b', cards: ['b'] });
    await call('board_put_cards', { board: 'b', cards: [kpi('c', 3)] });
    const result = data(await call('board_changes', { board: 'b', since: 1 }));
    expect(result).toMatchObject({ since: 1, base: 1, exact: true, version: 4 });
    expect(result.added).toEqual([{ id: 'c', type: 'kpi', title: 'C' }]);
    expect(result.modified).toEqual([{ id: 'a', type: 'kpi', title: 'A', fields: ['tone', 'content.value'] }]);
    expect(result.removed).toEqual([{ id: 'b', title: 'B' }]);
  });

  it('restricts to some cards with their content, and says when nothing changed', async () => {
    await call('board_apply', { board: 'b', title: 'B', cards: [kpi('a', 1), kpi('b', 2)] });
    await call('board_patch_cards', { board: 'b', patches: [{ card: 'a', content: { value: 9 } }, { card: 'b', content: { value: 8 } }] });
    const only = data(await call('board_changes', { board: 'b', since: 1, cards: ['a'] }));
    expect(only.modified.map((c: { id: string }) => c.id)).toEqual(['a']);
    expect(only.details).toMatchObject([{ id: 'a', content: { value: 9 } }]);
    expect(text(await call('board_changes', { board: 'b', since: 2 }))).toContain('No change');
  });

  it('explains a version that does not exist or is no longer kept', async () => {
    await call('board_apply', { board: 'b', title: 'B', cards: [kpi('a', 1)] });
    const ahead = await call('board_changes', { board: 'b', since: 7 });
    expect(ahead.isError).toBe(true);
    expect(text(ahead)).toContain('does not exist yet');
    // Writes without history (source refreshes) leave holes: the closest older version is used.
    await call('board_patch_cards', { board: 'b', patches: [{ card: 'a', content: { value: 2 } }] });
    await ctx.store.patchCards('b', [{ card: 'a', content: { value: 3 } }], { history: false });
    await call('board_patch_cards', { board: 'b', patches: [{ card: 'a', content: { value: 4 } }] });
    const approx = data(await call('board_changes', { board: 'b', since: 2 }));
    expect(approx).toMatchObject({ base: 1, exact: false, note: expect.stringContaining('closest older') });
    const missing = await call('board_changes', { board: 'nope', since: 0 });
    expect(text(missing)).toContain('does not exist');
  });

  it('reports a version older than everything kept', async () => {
    await ctx.store.configureBoard('b', { title: 'B' });
    await ctx.store.configureBoard('b', { title: 'B2' }, { history: false });
    const result = await call('board_changes', { board: 'b', since: 1 });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('no longer kept');
  });
});

describe('ifUnchangedSince and owners', () => {
  it('refuses a patch or put on a card changed after the given time, naming it', async () => {
    await call('board_put_cards', { board: 'b', cards: [kpi('a', 1), kpi('b', 1)] });
    const seen = (await ctx.store.getBoard('b'))!.cards[0]!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    await call('board_patch_cards', { board: 'b', patches: [{ card: 'a', content: { value: 2 } }] });
    const refused = await call('board_patch_cards', { board: 'b', patches: [{ card: 'a', ifUnchangedSince: seen, content: { value: 3 } }, { card: 'b', content: { value: 3 } }] });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/"a" \(updatedAt .+\)/);
    expect((await ctx.store.getBoard('b'))!.cards[1]!.content).toMatchObject({ value: 1 });
    const put = await call('board_put_cards', { board: 'b', cards: [{ ...kpi('a', 4), ifUnchangedSince: seen }] });
    expect(put.isError).toBe(true);
    const fresh = (await ctx.store.getBoard('b'))!.cards[0]!.updatedAt;
    const ok = await call('board_put_cards', { board: 'b', cards: [{ ...kpi('a', 4), ifUnchangedSince: fresh }] });
    expect(ok.isError).toBeFalsy();
    // The field is a write condition, not card data.
    expect((await ctx.store.getBoard('b'))!.cards[0]).not.toHaveProperty('ifUnchangedSince');
  });

  it('stamps the owner from "as", refuses other owners unless forced, and filters board_get by owner', async () => {
    await call('board_put_cards', { board: 'b', cards: [kpi('mine', 1)], as: 'alpha' });
    await call('board_put_cards', { board: 'b', cards: [kpi('theirs', 1)], as: 'beta' });
    expect((await ctx.store.getBoard('b'))!.cards.map((c) => c.owner)).toEqual(['alpha', 'beta']);
    const refused = await call('board_patch_cards', { board: 'b', patches: [{ card: 'theirs', content: { value: 2 } }], as: 'alpha' });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain('"theirs" (owner beta)');
    expect((await call('board_patch_cards', { board: 'b', patches: [{ card: 'theirs', content: { value: 2 } }], as: 'alpha', force: true })).isError).toBeFalsy();
    // Without "as", nothing changes for existing callers.
    expect((await call('board_patch_cards', { board: 'b', patches: [{ card: 'theirs', content: { value: 3 } }] })).isError).toBeFalsy();
    const mine = data(await call('board_get', { board: 'b', owner: 'alpha' }));
    expect(mine.cards.map((c: { id: string }) => c.id)).toEqual(['mine']);
    expect(mine.cards[0].owner).toBe('alpha');
    const full = data(await call('board_get', { board: 'b', owner: 'beta', mode: 'full' }));
    expect(full.cards.map((c: { id: string }) => c.id)).toEqual(['theirs']);
    const history = (await call('board_history', { board: 'b' })).structuredContent as { versions: { author?: string }[] };
    expect(history.versions.map((v) => v.author)).toContain('alpha');
  });

  it('prunes only the writer\'s own cards when "as" is given', async () => {
    await call('board_put_cards', { board: 'b', cards: [kpi('a1', 1), kpi('a2', 1)], as: 'alpha' });
    await call('board_put_cards', { board: 'b', cards: [kpi('b1', 1)], as: 'beta' });
    await call('board_apply', { board: 'b', cards: [kpi('a1', 2)], prune: true, as: 'alpha', confirm: true });
    expect((await ctx.store.getBoard('b'))!.cards.map((c) => c.id)).toEqual(['a1', 'b1']);
    const removed = await call('board_remove_cards', { board: 'b', cards: ['b1'], as: 'alpha' });
    expect(removed.isError).toBe(true);
    const cleared = await call('board_clear', { board: 'b', as: 'alpha', confirm: true });
    expect(text(cleared)).toContain('owner beta');
  });
});

describe('board_report', () => {
  it('upserts each agent in the agents section, with progress, journal and links', async () => {
    await call('board_report', { board: 'run', agent: 'tests', state: 'running', step: 1, total: 4, message: 'unit tests' });
    await call('board_report', { board: 'run', agent: 'lint', state: 'failed', message: '3 errors', links: [{ label: 'CI', href: 'https://ci.example/1' }] });
    const result = await call('board_report', { board: 'run', agent: 'tests', state: 'done', message: 'all green' });
    expect(result.isError).toBeFalsy();
    const board = (await ctx.store.getBoard('run'))!;
    expect(board.sections).toEqual([{ id: 'agents', title: 'Agents' }]);
    const byId = Object.fromEntries(board.cards.map((c) => [c.id, c]));
    expect(byId['agents-status']).toMatchObject({
      tone: 'error',
      content: {
        items: [
          { label: 'tests', status: 'ok', detail: 'all green' },
          { label: 'lint', status: 'error', detail: '3 errors' },
        ],
      },
    });
    expect(byId['agents-progress']!.content).toMatchObject({ items: [{ label: 'tests', value: 4, max: 4, valueLabel: '4 / 4' }] });
    expect(byId['agents-journal']!.content).toMatchObject({ type: 'timeline' });
    expect((byId['agents-journal']!.content as { events: unknown[] }).events).toHaveLength(3);
    expect(byId['agents-links']!.content).toMatchObject({ items: [{ label: 'CI', href: 'https://ci.example/1', meta: 'lint' }] });
    const history = (await call('board_history', { board: 'run' })).structuredContent as { versions: { author?: string }[] };
    expect(history.versions[0]!.author).toBe('tests');
  });

  it('keeps a card the user rearranged and caps the journal', async () => {
    await call('board_report', { board: 'run', agent: 'a', state: 'running', message: 'go' });
    await call('board_patch_cards', { board: 'run', patches: [{ card: 'agents-journal', span: 6, title: 'Log' }] });
    const { AGENTS_JOURNAL_KEEP } = ctx.store;
    const board = (await ctx.store.getBoard('run'))!;
    const journal = board.cards.find((c) => c.id === 'agents-journal')!;
    await ctx.store.patchCards('run', [
      { card: 'agents-journal', content: { events: Array.from({ length: AGENTS_JOURNAL_KEEP }, (_, i) => ({ time: String(i), label: 'old' })) } },
    ]);
    await call('board_report', { board: 'run', agent: 'a', state: 'blocked', message: 'need you' });
    const after = (await ctx.store.getBoard('run'))!.cards.find((c) => c.id === 'agents-journal')!;
    expect(after).toMatchObject({ span: 6, title: 'Log' });
    expect(journal.section).toBe('agents');
    const events = (after.content as { events: { label: string }[] }).events;
    expect(events).toHaveLength(AGENTS_JOURNAL_KEEP);
    expect(events.at(-1)!.label).toBe('a · blocked');
  });
});

describe('board_feedback and board_await_answer', () => {
  it('lists acks of cards still on the board and answered prompts, filtered by time', async () => {
    const { addFeedback } = await import('@/lib/board/feedback');
    await call('board_put_cards', { board: 'b', cards: [kpi('a', 1), prompt()] });
    addFeedback('b', { card: 'a', kind: 'ack' }, '2026-01-01T00:00:00.000Z');
    addFeedback('b', { card: 'gone', kind: 'ack' }, '2026-01-02T00:00:00.000Z');
    await ctx.store.answerPrompt('b', 'ask', { pick: 'b' });
    const all = data(await call('board_feedback', { board: 'b' }));
    expect(all.acks).toEqual([{ card: 'a', kind: 'ack', at: '2026-01-01T00:00:00.000Z' }]);
    expect(all.answers).toMatchObject([{ card: 'ask', values: { pick: 'b' } }]);
    const recent = data(await call('board_feedback', { board: 'b', since: '2026-01-01T12:00:00Z' }));
    expect(recent.acks).toEqual([]);
    expect(recent.answers).toHaveLength(1);
  });

  it('returns an answer given before, or while, it waits', async () => {
    await call('board_put_cards', { board: 'b', cards: [prompt('one'), prompt('two')] });
    await ctx.store.answerPrompt('b', 'one', { pick: 'a' });
    expect(data(await call('board_await_answer', { board: 'b', card: 'one', timeoutSec: 1 }))).toMatchObject({ answered: true, values: { pick: 'a' } });
    const waiting = call('board_await_answer', { board: 'b', card: 'two', timeoutSec: 10 });
    await new Promise((r) => setTimeout(r, 50));
    await ctx.store.answerPrompt('b', 'two', { pick: 'b' });
    expect(data(await waiting)).toMatchObject({ answered: true, values: { pick: 'b' } });
  });

  it('times out with answered false, and fails for a missing or non-prompt card', async () => {
    await call('board_put_cards', { board: 'b', cards: [prompt(), kpi('k', 1)] });
    expect(data(await call('board_await_answer', { board: 'b', card: 'ask', timeoutSec: 1 }))).toMatchObject({ answered: false });
    expect((await call('board_await_answer', { board: 'b', card: 'k', timeoutSec: 1 })).isError).toBe(true);
    expect(text(await call('board_await_answer', { board: 'b', card: 'zz', timeoutSec: 1 }))).toContain('not on board');
  });

  it('stops waiting when the card is removed', async () => {
    await call('board_put_cards', { board: 'b', cards: [prompt()] });
    const waiting = call('board_await_answer', { board: 'b', card: 'ask', timeoutSec: 10 });
    await new Promise((r) => setTimeout(r, 50));
    await ctx.store.removeCards('b', ['ask']);
    expect((await waiting).isError).toBe(true);
  });
});

describe('board_snapshot and resources', () => {
  it('returns the board as Markdown, by section or only issues', async () => {
    await call('board_apply', {
      board: 'b',
      title: 'Snap',
      sections: [{ id: 's', title: 'Section S' }],
      cards: [kpi('ok', 1), { ...kpi('bad', 2), tone: 'error', section: 's' }],
    });
    const all = text(await call('board_snapshot', { board: 'b' }));
    expect(all).toContain('# Snap');
    expect(all).not.toContain('---\ntitle');
    expect(text(await call('board_snapshot', { board: 'b', section: 's' }))).not.toContain('### OK');
    expect(text(await call('board_snapshot', { board: 'b', onlyIssues: true }))).toContain('### BAD');
    expect((await call('board_snapshot', { board: 'b', section: 'zz' })).isError).toBe(true);
    expect((await call('board_snapshot', { board: 'none' })).isError).toBe(true);
  });

  it('serves board://{id}/markdown and board://{id}/feedback', async () => {
    const { addFeedback } = await import('@/lib/board/feedback');
    await call('board_put_cards', { board: 'b', cards: [kpi('a', 1)] });
    addFeedback('b', { card: 'a', item: 'x', kind: 'ack' });
    const md = await client.readResource({ uri: 'board://b/markdown' });
    expect((md.contents[0] as { text: string }).text).toContain('title: "b"');
    const fb = await client.readResource({ uri: 'board://b/feedback' });
    expect(JSON.parse((fb.contents[0] as { text: string }).text)).toMatchObject([{ card: 'a', item: 'x' }]);
    await expect(client.readResource({ uri: 'board://nope/markdown' })).rejects.toThrow(/not found/i);
  });

  it('publishes resource notifications when boards and feedback change', async () => {
    const handler = (globalThis as { __boardMcp?: McpHttpHandler }).__boardMcp!;
    const events: unknown[] = [];
    const off = handler.bus.subscribe((event) => events.push(event));
    try {
      await ctx.store.configureBoard('fresh', { title: 'F' });
      await ctx.store.configureBoard('fresh', { title: 'F2' });
      const { addFeedback } = await import('@/lib/board/feedback');
      await ctx.store.putCards('fresh', [kpi('a', 1)]);
      addFeedback('fresh', { card: 'a', kind: 'ack' });
      await ctx.store.deleteBoard('fresh');
    } finally {
      off();
    }
    expect(events).toContainEqual({ kind: 'resource_updated', uri: 'board://fresh' });
    expect(events).toContainEqual({ kind: 'resource_updated', uri: 'board://fresh/markdown' });
    expect(events).toContainEqual({ kind: 'resource_updated', uri: 'board://fresh/feedback' });
    // Once when it appears, once when it goes: not on every write.
    expect(events.filter((e) => (e as { kind: string }).kind === 'resources_list_changed')).toHaveLength(2);
  });
});

describe('configure present', () => {
  it('sets and ends the presentation, and drops it with its section', async () => {
    await call('board_configure', { board: 'p', sections: [{ id: 's', title: 'S' }], present: { section: 's', follow: true } });
    expect((await ctx.store.getBoard('p'))!.present).toEqual({ section: 's', follow: true });
    const unknown = await call('board_configure', { board: 'p', present: { section: 'zz' } });
    expect(unknown.isError).toBe(true);
    const dropped = await call('board_configure', { board: 'p', sections: [] });
    expect((dropped.structuredContent as { warnings: string[] }).warnings.join(' ')).toContain('whole board');
    expect((await ctx.store.getBoard('p'))!.present).toEqual({ follow: true });
    await call('board_configure', { board: 'p', present: null });
    expect((await ctx.store.getBoard('p'))!.present).toBeUndefined();
  });
});

describe('elicitation of destructive calls', () => {
  const six = Array.from({ length: 6 }, (_, i) => kpi('c' + i, i));

  it('asks a client that declares elicitation, and acts on yes', async () => {
    const asked: string[] = [];
    const yes = await connect((params) => {
      asked.push(params.message);
      return { action: 'accept', content: { confirm: true } };
    });
    await ctx.store.applyBoard('b', { title: 'Big', cards: six });
    const removed = await callWith(yes, 'board_remove_cards', { board: 'b', cards: six.map((c) => c.id) });
    expect(removed.isError).toBeFalsy();
    expect(asked).toEqual(['Remove 6 cards from the board "Big"?']);
    expect((await ctx.store.getBoard('b'))!.cards).toEqual([]);
    await ctx.store.putCards('b', [kpi('x', 1)]);
    expect((await callWith(yes, 'board_clear', { board: 'b' })).isError).toBeFalsy();
    expect((await callWith(yes, 'board_delete', { board: 'b' })).structuredContent).toMatchObject({ deleted: true });
    expect(asked).toHaveLength(3);
  });

  it('changes nothing when the user declines', async () => {
    const no = await connect(() => ({ action: 'decline' }));
    await ctx.store.applyBoard('b', { title: 'Big', cards: six });
    const pruned = await callWith(no, 'board_apply', { board: 'b', cards: [kpi('c0', 0)], prune: true });
    expect(pruned.isError).toBe(true);
    expect(text(pruned)).toContain('declined');
    expect(text(await callWith(no, 'board_delete', { board: 'b' }))).toContain('declined');
    expect((await ctx.store.getBoard('b'))!.cards).toHaveLength(6);
  });

  it('asks again when the board changed while the user was asked', async () => {
    await ctx.store.applyBoard('b', { title: 'Big', cards: six });
    let rounds = 0;
    const racing = await connect(() => {
      rounds++;
      return { action: 'accept', content: { confirm: true } };
    });
    // Change the board during the first question only.
    const original = racing.callTool.bind(racing);
    let changed = false;
    racing.setRequestHandler('elicitation/create', async () => {
      rounds++;
      if (!changed) {
        changed = true;
        await ctx.store.putCards('b', [kpi('late', 9)]);
      }
      return { action: 'accept', content: { confirm: true } };
    });
    const cleared = (await original({ name: 'board_clear', arguments: { board: 'b' } })) as ToolResult;
    expect(cleared.isError).toBeFalsy();
    expect(rounds).toBe(2);
    expect((await ctx.store.getBoard('b'))!.cards).toEqual([]);
  });

  it('refuses a client without elicitation until it passes confirm: true, saying what would go', async () => {
    await ctx.store.applyBoard('b', { title: 'Big', cards: six });
    const ids = six.map((c) => c.id);
    const refused = await call('board_remove_cards', { board: 'b', cards: ids });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toBe(
      'Confirmation needed, nothing was changed: Remove 6 cards from the board "Big"? Ask the user in the conversation; only if they agree, call board_remove_cards again with the same arguments plus "confirm": true.',
    );
    const pruned = await call('board_apply', { board: 'b', cards: [kpi('c0', 0)], prune: true });
    expect(text(pruned)).toMatch(/Remove 5 card\(s\) from the board "Big" \(c1, c2, c3, c4, c5\)\?.*board_apply again/);
    expect(text(await call('board_clear', { board: 'b' }))).toContain('Remove all 6 card(s) of the board "Big"?');
    expect(text(await call('board_delete', { board: 'b', purge: true }))).toContain('Delete the board "Big" (6 card(s)) and erase its whole history?');
    expect((await call('board_clear', { board: 'b', confirm: false })).isError).toBe(true);
    expect((await ctx.store.getBoard('b'))!.cards).toHaveLength(6);
    // Below the threshold nothing is asked; an empty or missing board needs no confirmation either.
    expect((await call('board_remove_cards', { board: 'b', cards: ['c5'] })).isError).toBeFalsy();
    expect((await call('board_remove_cards', { board: 'b', cards: ids, confirm: true })).isError).toBeFalsy();
    expect((await ctx.store.getBoard('b'))!.cards).toEqual([]);
    expect((await call('board_clear', { board: 'b' })).isError).toBeFalsy();
    expect((await call('board_delete', { board: 'b', confirm: true })).structuredContent).toMatchObject({ deleted: true });
    expect((await call('board_delete', { board: 'never' })).structuredContent).toMatchObject({ deleted: false });
  });

  it('keeps asking a client that can elicit, whatever confirm says', async () => {
    const asked: string[] = [];
    const no = await connect((p) => (asked.push(p.message), { action: 'decline' }));
    await ctx.store.applyBoard('b', { title: 'Big', cards: six });
    expect(text(await callWith(no, 'board_clear', { board: 'b', confirm: true }))).toContain('declined');
    expect(asked).toEqual(['Remove all 6 card(s) of the board "Big"?']);
    expect((await ctx.store.getBoard('b'))!.cards).toHaveLength(6);
  });

  it('runs below the thresholds without asking', async () => {
    const asked: string[] = [];
    const yes = await connect((p) => (asked.push(p.message), { action: 'accept', content: { confirm: true } }));
    await ctx.store.applyBoard('b', { cards: six.slice(0, 5) });
    expect((await callWith(yes, 'board_remove_cards', { board: 'b', cards: ['c0', 'c1', 'c2', 'c3', 'c4'] })).isError).toBeFalsy();
    expect((await callWith(yes, 'board_apply', { board: 'b', cards: [kpi('n', 1)], prune: true })).isError).toBeFalsy();
    expect(asked).toEqual([]);
    expect((await callWith(yes, 'board_delete', { board: 'never' })).structuredContent).toMatchObject({ deleted: false });
  });
});

describe('request state', () => {
  it('signs the confirmation state and refuses a forged one', async () => {
    const { verifyRequestState, digest } = await import('./confirm');
    const fakeCtx = { mcpReq: { method: 'tools/call' } } as never;
    await expect(verifyRequestState('v1.eyJwIjp7fX0.AAAA', fakeCtx)).rejects.toThrow(/mac|malformed|expired|bind/);
    expect(digest({ b: 1, a: [{ y: 1, x: undefined, z: 2 }] })).toBe(digest({ a: [{ z: 2, y: 1 }], b: 1 }));
  });
});
