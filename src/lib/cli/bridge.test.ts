import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBridge, sseSplitter } from '../../../scripts/lib/bridge.mjs';
import { cliHarness } from './harness';

let h: Awaited<ReturnType<typeof cliHarness>>;
beforeEach(async () => {
  h = await cliHarness();
});
afterEach(async () => {
  await h.ctx.cleanup();
});

const MCP_URL = 'http://127.0.0.1:3333/api/mcp';
const lines = (text: string) => text.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };

const okJson = async () => new Response('{}', { headers: { 'content-type': 'application/json' } });

describe('mcp-bridge', () => {
  it('relays a whole session from stdin to the real endpoint and back', async () => {
    const input = new PassThrough();
    const done = h.run(['mcp-bridge', '--url', MCP_URL], { stdinStream: input });
    input.write(`${JSON.stringify(initialize)}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'board_put_cards', arguments: { board: 'demo', cards: [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }] } } })}\n`);
    input.write('not json\n');
    input.end();
    expect(await done).toBe(0);
    const replies = lines(h.io.out);
    expect(replies.find((r) => r.id === 1)?.result.protocolVersion).toBeTruthy();
    expect(replies.find((r) => r.id === 2)?.result.content[0].text).toContain('saved on "demo"');
    expect(replies).toContainEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    expect(await h.ctx.store.getBoard('demo')).not.toBeNull();
  });

  it('answers a request with an error when the server is unreachable or answers badly', async () => {
    let out = '';
    const logs: string[] = [];
    let mode = 'down';
    const fetch = async (_url: string, init: RequestInit) => {
      if (init.method === 'DELETE') throw new Error('gone');
      if (mode === 'down') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      if (mode === 'html') return new Response('<h1>502</h1>', { status: 502 });
      if (mode === 'empty500') return new Response('', { status: 500 });
      if (mode === 'batch') return new Response(JSON.stringify([{ jsonrpc: '2.0', id: 5, result: {} }, { jsonrpc: '2.0', method: 'n' }]), { headers: { 'content-type': 'application/json', 'mcp-session-id': 's' } });
      return new Response(null, { status: 202 });
    };
    const bridge = createBridge({ url: MCP_URL, fetch: fetch as never, write: (t: string) => (out += t), log: (t: string) => logs.push(t) });
    await bridge.send(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }));
    await bridge.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/x' }));
    mode = 'html';
    await bridge.send(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list' }));
    mode = 'empty500';
    await bridge.send(JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' }));
    mode = 'accepted';
    await bridge.send(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/y' }));
    mode = 'batch';
    await bridge.send(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }));
    await bridge.send('   ');
    await bridge.close();
    expect(lines(out)).toEqual([
      { jsonrpc: '2.0', id: 3, error: { code: -32000, message: `Cannot reach the board server at ${MCP_URL}. Is it running?` } },
      { jsonrpc: '2.0', id: 4, error: { code: -32000, message: 'The board server answered HTTP 502: <h1>502</h1>' } },
      { jsonrpc: '2.0', id: 6, error: { code: -32000, message: 'The board server answered HTTP 500.' } },
      { jsonrpc: '2.0', id: 5, result: {} },
      { jsonrpc: '2.0', method: 'n' },
    ]);
    expect(logs[0]).toBe('board server unreachable: ECONNREFUSED');
  });

  it('turns an unexpected relay failure into an error reply', async () => {
    let out = '';
    const bridge = createBridge({ url: MCP_URL, fetch: (async () => {
      const r = await okJson();
      Object.defineProperty(r, 'text', { value: () => Promise.reject(new Error('stream broke')) });
      return r;
    }) as never, write: (t: string) => (out += t) });
    await bridge.send(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping' }));
    expect(lines(out)).toEqual([{ jsonrpc: '2.0', id: 9, error: { code: -32000, message: 'Relay error: stream broke' } }]);
  });

  it('refuses a --url that is not http(s)', async () => {
    expect(await h.run(['mcp-bridge', '--url', 'file:///etc/passwd'])).toBe(2);
    expect(h.io.err).toContain('--url must be an http(s) URL');
  });
});

describe('sseSplitter', () => {
  it('emits each event as its chunks complete, and skips non-JSON events', () => {
    const seen: unknown[] = [];
    const s = sseSplitter((m: unknown) => seen.push(m));
    s.push('event: message\ndata: {"a":');
    expect(seen).toEqual([]);
    s.push('1}\n\n: ping\n\ndata: nope\n\ndata: {"b":2}');
    expect(seen).toEqual([{ a: 1 }]);
    s.end();
    expect(seen).toEqual([{ a: 1 }, { b: 2 }]);
    s.end();
  });
});