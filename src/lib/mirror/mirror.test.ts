import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { freshStore } from '@/test/fresh-store';
import { loadMirror, MirrorConfig, mirrorFile } from './config';

const TOKEN = 'tok_0123456789abcdefghijkl';

let ctx: Awaited<ReturnType<typeof freshStore>>;
let mirror: Awaited<ReturnType<typeof import('./server').listenMirror>> | undefined;
let base = '';

beforeEach(async () => {
  ctx = await freshStore();
  await ctx.store.applyBoard('pub', { title: 'Public', cards: [{ id: 'k', title: 'Charge', content: { type: 'kpi', value: 42 } }] });
  await ctx.store.applyBoard('secret', { title: 'Secret', cards: [] });
  const { listenMirror } = await import('./server');
  mirror = await listenMirror({ bind: '127.0.0.1', port: 0, boards: ['pub', 'gone'], token: TOKEN }, '/* css */');
  base = 'http://127.0.0.1:' + (mirror.server.address() as { port: number }).port;
});
afterEach(async () => {
  await mirror?.close();
  mirror = undefined;
  await ctx.cleanup();
});

const cookie = 'board_mirror=' + TOKEN;
const get = (p: string, headers: Record<string, string> = {}) => fetch(base + p, { headers, redirect: 'manual' });

describe('LAN mirror access', () => {
  it('trades the token in the URL for an HttpOnly cookie, then serves the read-only page', async () => {
    const first = await get('/b/pub?k=' + TOKEN);
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toBe('/b/pub');
    expect(first.headers.get('set-cookie')).toMatch(/^board_mirror=tok_[^;]+; HttpOnly; SameSite=Strict; Path=\//);
    const page = await get('/b/pub', { cookie: 'other=1; ' + cookie });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toMatch(/script-src 'nonce-/);
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    const html = await page.text();
    expect(html).toContain('Public');
    expect(html).toContain('Miroir en lecture seule');
    expect((await get('/b/pub', { cookie })).status).toBe(200);
    const head = await fetch(base + '/b/pub', { method: 'HEAD', headers: { cookie } });
    expect(head.status).toBe(200);
  });

  it('refuses a missing or wrong token', async () => {
    expect((await get('/b/pub')).status).toBe(401);
    expect((await get('/b/pub?k=wrong')).status).toBe(401);
    expect((await get('/b/pub', { cookie: 'board_mirror=wrong' })).status).toBe(401);
    expect((await get('/b/pub/events')).status).toBe(401);
  });

  it('does not tell a guest without the token which boards are published', async () => {
    for (const p of ['/b/pub', '/b/secret', '/b/nope', '/b/secret/events', '/b/nope?k=wrong']) {
      const response = await get(p);
      expect({ p, status: response.status }).toEqual({ p, status: 401 });
    }
    expect(await (await get('/b/secret')).text()).toBe(await (await get('/b/pub')).text());
  });

  it('never routes the MCP endpoint, the list, other boards, history, feedback, answers or exports', async () => {
    for (const p of ['/', '/api/mcp', '/api/boards/stream', '/api/boards/pub/stream', '/api/boards/pub/feedback', '/api/boards/pub/cards/k/answer', '/api/boards/pub/export?format=html', '/b/secret', '/b/secret?k=' + TOKEN, '/b/pub/history', '/_next/static/x.js', '/b/PUB', '/b/pub/']) {
      const response = await get(p, { cookie });
      expect({ p, status: response.status }).toEqual({ p, status: 404 });
    }
  });

  it('refuses every write method before routing, MCP JSON-RPC included', async () => {
    const init = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    for (const [method, p] of [['POST', '/api/mcp'], ['POST', '/b/pub'], ['PUT', '/b/pub'], ['DELETE', '/b/pub'], ['PATCH', '/b/pub/events'], ['POST', '/api/boards/pub/feedback'], ['OPTIONS', '/b/pub']] as const) {
      const response = await fetch(base + p, { method, headers: { cookie, 'content-type': 'application/json' }, body: method === 'OPTIONS' ? undefined : init });
      expect({ method, p, status: response.status }).toEqual({ method, p, status: 405 });
      expect(response.headers.get('allow')).toBe('GET, HEAD');
    }
  });

  it('answers 404 for a listed board that does not exist, 400 for an unparsable target', async () => {
    expect((await get('/b/gone', { cookie })).status).toBe(404);
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(base, { path: '//[', headers: { cookie } }, (res) => resolve(res.statusCode ?? 0));
      req.on('error', reject);
      req.end();
    });
    expect([400, 404]).toContain(status);
  });

  it('streams a change event when the board changes', async () => {
    const controller = new AbortController();
    const response = await fetch(base + '/b/pub/events', { headers: { cookie }, signal: controller.signal });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let seen = decoder.decode((await reader.read()).value);
    expect(seen).toContain('retry:');
    await ctx.store.patchCard('pub', 'k', { content: { type: 'kpi', value: 43 } });
    while (!seen.includes('event: change')) seen += decoder.decode((await reader.read()).value);
    expect(seen).toMatch(/event: change\ndata: \d+/);
    controller.abort();
    const head = await fetch(base + '/b/pub/events', { method: 'HEAD', headers: { cookie } });
    expect(head.status).toBe(200);
  });

  it('caps open streams', async () => {
    const { mirrorHandler } = await import('./server');
    expect(typeof mirrorHandler).toBe('function');
    const controllers: AbortController[] = [];
    // Held on purpose: an unreferenced streaming Response can be garbage-collected, which closes its
    // connection and frees a slot on the server, so the 65th stream would sometimes get through.
    const open: Response[] = [];
    let last = 0;
    for (let i = 0; i < 65; i++) {
      const controller = new AbortController();
      controllers.push(controller);
      const response = await fetch(base + '/b/pub/events', { headers: { cookie }, signal: controller.signal });
      open.push(response);
      last = response.status;
    }
    expect(last).toBe(429);
    expect(open.filter((r) => r.status === 200)).toHaveLength(64);
    for (const c of controllers) c.abort();
  });
});

describe('helpers', () => {
  it('compares tokens and reads cookies', async () => {
    const { cookieValue, lanAddresses, tokenMatches } = await import('./server');
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches('x', TOKEN)).toBe(false);
    expect(tokenMatches(undefined, TOKEN)).toBe(false);
    expect(cookieValue('a=1; b = 2', 'b')).toBe('2');
    expect(cookieValue(undefined, 'b')).toBeUndefined();
    expect(lanAddresses('192.168.1.2')).toEqual(['192.168.1.2']);
    expect(lanAddresses('fe80::1')).toEqual(['[fe80::1]']);
    const nets = { eth0: [{ family: 'IPv4', internal: false, address: '10.0.0.5' }, { family: 'IPv6', internal: false, address: 'fe80::2' }], lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }] };
    expect(lanAddresses('0.0.0.0', nets as never)).toEqual(['10.0.0.5']);
    expect(lanAddresses('::', {})).toEqual(['<adresse-de-cette-machine>']);
  });
});

/** A free port at or above 1024 (the schema's minimum), found by letting the system pick one. */
async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const probe = createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const { port: picked } = probe.address() as { port: number };
        probe.close(() => resolve(picked));
      });
    });
    if (port >= 1024 && port !== 3333) return port;
  }
}

describe('mirror.json', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'board-mirror-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const good = { bind: '0.0.0.0', port: 3334, boards: ['pub'], token: TOKEN };

  it('is off when absent and read when valid', async () => {
    expect(await loadMirror(path.join(dir, 'none.json'))).toBeNull();
    const file = path.join(dir, 'mirror.json');
    await writeFile(file, JSON.stringify(good));
    if (process.platform !== 'win32') await chmod(file, 0o600);
    expect(await loadMirror(file, 3333)).toEqual(good);
  });

  it('refuses bad files with a readable reason', async () => {
    const file = path.join(dir, 'mirror.json');
    const cases: [string, RegExp][] = [
      ['{ nope', /not valid JSON/],
      [JSON.stringify({ ...good, bind: 'example.com' }), /bind must be an IP/],
      [JSON.stringify({ ...good, token: 'short' }), /at least 24/],
      [JSON.stringify({ ...good, token: TOKEN + ';x' }), /letters, digits/],
      [JSON.stringify({ ...good, boards: [] }), /boards/],
      [JSON.stringify({ ...good, extra: 1 }), /extra/],
      [JSON.stringify({ ...good, port: 3333 }), /board's own port/],
    ];
    for (const [content, reason] of cases) {
      await writeFile(file, content);
      if (process.platform !== 'win32') await chmod(file, 0o600);
      await expect(loadMirror(file, 3333)).rejects.toThrow(reason);
    }
    await expect(loadMirror(dir)).rejects.toThrow(/cannot read/);
  });

  it.skipIf(process.platform === 'win32')('refuses a file others can write', async () => {
    const file = path.join(dir, 'mirror.json');
    await writeFile(file, JSON.stringify(good));
    await chmod(file, 0o666);
    await expect(loadMirror(file, 3333)).rejects.toThrow(/others can write/);
  });

  it('is found from BOARD_MIRROR or ./data/mirror.json', () => {
    expect(mirrorFile({ BOARD_MIRROR: path.join(dir, 'm.json') }, '/x')).toBe(path.join(dir, 'm.json'));
    expect(mirrorFile({}, path.resolve('/w'))).toBe(path.join(path.resolve('/w'), 'data', 'mirror.json'));
    expect(MirrorConfig.safeParse(good).success).toBe(true);
  });

  it('starts once per process from the file and logs its URLs, or why it did not start', async () => {
    const { ensureMirrorStarted, stopMirror } = await import('./server');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await ensureMirrorStarted(path.join(dir, 'none.json'))).toBeNull();
    await stopMirror();
    const file = path.join(dir, 'mirror.json');
    await writeFile(file, JSON.stringify({ ...good, bind: '127.0.0.1', port: 0 }));
    if (process.platform !== 'win32') await chmod(file, 0o600);
    // port 0 is refused by the schema (min 1024): the error is logged, the server keeps going.
    expect(await ensureMirrorStarted(file)).toBeNull();
    expect(error).toHaveBeenCalledWith('[board] LAN mirror not started:', expect.stringContaining('port'));
    await stopMirror();
    // A port the system just handed out, not a fixed one another program or a reserved range may hold.
    const port = await freePort();
    await writeFile(file, JSON.stringify({ ...good, bind: '127.0.0.1', port }));
    if (process.platform !== 'win32') await chmod(file, 0o600);
    const started = await ensureMirrorStarted(file);
    expect(started?.urls[0]).toBe('http://127.0.0.1:' + port + '/b/pub?k=' + TOKEN);
    expect(await ensureMirrorStarted(file)).toBe(started);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('LAN mirror'));
    await stopMirror();
  });
});
