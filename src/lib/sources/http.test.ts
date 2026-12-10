import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ResolvedHttp } from './config';
import { guardedLookup, httpGet, readHttpSource, type Lookup } from './http';
import { parseHostEntry } from './net';

let server: Server;
let base: string;
const seen: IncomingMessage[] = [];
let handler: (req: IncomingMessage, res: ServerResponse) => void = (_req, res) => res.end('ok');

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(req);
    handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const source = (over: Partial<ResolvedHttp> = {}): ResolvedHttp => {
  const url = over.url ?? `${base}/data?token=secret`;
  return { board: 'b', card: 'c', url, every: 60, parse: 'text', hosts: [parseHostEntry('127.0.0.1')], display: url.split('?')[0]!, ...over };
};

const publicDns: Lookup = (_host, _opts, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }]);
const failing: Lookup = (_host, _opts, cb) => cb(Object.assign(new Error('nope'), { code: 'ENOTFOUND' }), '');
const local: Lookup = (_host, _opts, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]);
const two: Lookup = (_h, _o, cb) => cb(null, [{ address: '10.0.0.1', family: 4 }, { address: 'fd00::1', family: 6 }]);
const none: Lookup = (_h, _o, cb) => cb(null, []);
describe('httpGet', () => {
  it('sends a GET with the auth header read from the environment', async () => {
    handler = (_req, res) => res.end('hello');
    const body = await httpGet(source({ auth: { header: 'Authorization', env: 'HA_TOKEN', prefix: 'Bearer ' } }), { env: { HA_TOKEN: 'abc' } });
    expect(body.toString()).toBe('hello');
    const req = seen.at(-1)!;
    expect(req.method).toBe('GET');
    expect(req.headers.authorization).toBe('Bearer abc');
    expect(req.url).toBe('/data?token=secret');
  });

  it('never follows a redirect and reports HTTP errors without the query string', async () => {
    handler = (_req, res) => {
      res.writeHead(302, { location: 'http://example.com/' });
      res.end();
    };
    const error = await httpGet(source()).catch((e: Error) => e);
    expect(String(error)).toContain('redirect not followed (HTTP 302)');
    expect(String(error)).not.toContain('secret');
    handler = (_req, res) => {
      res.writeHead(500);
      res.end('boom');
    };
    await expect(httpGet(source())).rejects.toThrow(`${base}/data: HTTP 500`);
  });

  it('caps the size, whether declared or streamed', async () => {
    handler = (_req, res) => res.end('x'.repeat(100));
    await expect(httpGet(source({ maxBytes: 10 }))).rejects.toThrow('response larger than 10 bytes');
    handler = (_req, res) => {
      res.write('x'.repeat(8));
      setTimeout(() => res.end('y'.repeat(8)), 10);
    };
    await expect(httpGet(source({ maxBytes: 10 }))).rejects.toThrow('response larger than 10 bytes');
  });

  it('gives up after the timeout', async () => {
    handler = () => {};
    await expect(httpGet(source({ timeout: 1 }))).rejects.toThrow('no answer within 1 s');
  });

  it('refuses hosts off the allow-list, public addresses and a missing secret', async () => {
    await expect(httpGet(source({ hosts: [parseHostEntry('nas')] }))).rejects.toThrow('host is not in the allow-list');
    await expect(httpGet(source({ url: 'http://8.8.8.8/', hosts: [{ host: '8.8.8.8' }] }))).rejects.toThrow('address outside the local network');
    await expect(httpGet(source({ auth: { header: 'X-Key', env: 'MISSING' } }), { env: {} })).rejects.toThrow('environment variable MISSING is not set');
    await expect(httpGet(source({ auth: { header: 'X-Key', env: 'K' } }), { env: { K: 'a\nb' } })).rejects.toThrow('holds a line break');
  });

  it('refuses a local name that resolves to a public address', async () => {
    const url = 'http://nas.local:1/x';
    await expect(httpGet(source({ url, hosts: [parseHostEntry('nas.local')] }), { lookup: publicDns })).rejects.toThrow('resolves to an address outside the local network');
    await expect(httpGet(source({ url, hosts: [parseHostEntry('nas.local')] }), { lookup: failing })).rejects.toThrow('http://nas.local:1/x: ENOTFOUND');
  });

  it('connects to a local name through the guarded lookup', async () => {
    handler = (_req, res) => res.end('via name');
    const port = new URL(base).port;
    const body = await httpGet(source({ url: `http://box.lan:${port}/`, hosts: [parseHostEntry('box.lan')] }), { lookup: local });
    expect(body.toString()).toBe('via name');
  });

  it('reports a refused connection by its code', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    await expect(httpGet(source({ url: `http://127.0.0.1:${port}/` }))).rejects.toThrow('ECONNREFUSED');
  });
});

describe('guardedLookup', () => {
  it('answers in the shape the caller asked for', async () => {
    const single = await new Promise<unknown[]>((resolve) => guardedLookup(two)('x', {}, (...args) => resolve(args)));
    expect(single).toEqual([null, '10.0.0.1', 4]);
    const all = await new Promise<unknown[]>((resolve) => guardedLookup(two)('x', { all: true }, (...args) => resolve(args)));
    expect(all[1]).toHaveLength(2);
    const empty = await new Promise<unknown[]>((resolve) => guardedLookup(none)('x', {}, (...args) => resolve(args)));
    expect(String(empty[0])).toContain('no address');
  });
});

describe('readHttpSource', () => {
  it('parses json with select, text and csv', async () => {
    handler = (_req, res) => res.end(JSON.stringify({ state: { temp: 21.5 } }));
    expect(await readHttpSource(source({ parse: 'json', select: 'state.temp' }))).toEqual({ kind: 'json', value: 21.5 });
    expect(await readHttpSource(source({ parse: 'json' }))).toEqual({ kind: 'json', value: { state: { temp: 21.5 } } });
    handler = (_req, res) => res.end('not json');
    await expect(readHttpSource(source({ parse: 'json' }))).rejects.toThrow('the response is not valid JSON');
    expect(await readHttpSource(source({ parse: 'text' }))).toEqual({ kind: 'text', value: 'not json' });
    handler = (_req, res) => res.end(Buffer.from('nom;valeur\ncafé;1,5\n', 'latin1'));
    expect(await readHttpSource(source({ parse: 'csv', delimiter: ';', decimal: ',', encoding: 'latin1' }))).toEqual({
      kind: 'csv',
      table: { columns: ['nom', 'valeur'], rows: [{ nom: 'café', valeur: 1.5 }] },
      column: 'valeur',
    });
  });
});
