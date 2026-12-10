import { describe, expect, it, vi } from 'vitest';
import { mcpEndpoint, run } from '../../../scripts/board.mjs';

describe('board --ws', () => {
  it('picks the workspace MCP endpoint from --ws or BOARD_WS', () => {
    expect(mcpEndpoint({}, {})).toBe('/api/mcp');
    expect(mcpEndpoint({ ws: 'alpha' }, {})).toBe('/api/mcp/alpha');
    expect(mcpEndpoint({}, { BOARD_WS: 'beta' })).toBe('/api/mcp/beta');
    expect(mcpEndpoint({ ws: 'alpha' }, { BOARD_WS: 'beta' })).toBe('/api/mcp/alpha');
    expect(() => mcpEndpoint({ ws: '../x' }, {})).toThrow(/Invalid workspace/);
  });

  it('sends board commands to that endpoint', async () => {
    const urls: string[] = [];
    const fetch = vi.fn<(url: string) => Promise<Response>>(async (url) => {
      urls.push(url);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32_001, message: 'Unknown workspace' } }), { headers: { 'content-type': 'application/json' } });
    });
    const err: string[] = [];
    const code = await run(['get', 'b', '--ws', 'alpha'], { fetch, env: { PORT: '3999' }, stdout: () => {}, stderr: (t: string) => err.push(t) });
    expect(code).not.toBe(0);
    expect(urls[0]).toBe('http://127.0.0.1:3999/api/mcp/alpha');
    expect(err.join('')).toContain('Unknown workspace');
  });

  it.each([
    [['export', 'notes', '--ws', 'projets'], {}, '--ws'],
    [['backup', '--ws', 'projets'], {}, '--ws'],
    [['restore-backup', 'bk'], { BOARD_WS: 'projets' }, 'BOARD_WS'],
  ])('refuses %j instead of acting on the default workspace', async (argv, env, from) => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const err: string[] = [];
    const code = await run(argv, { fetch, env: { PORT: '3999', ...env }, cwd: '/nonexistent', stdout: () => {}, stderr: (t: string) => err.push(t) });
    expect(code).toBe(2);
    expect(err.join('')).toContain(`only covers the default workspace; remove ${from} (workspace "projets")`);
    expect(fetch).not.toHaveBeenCalled();
  });
});
