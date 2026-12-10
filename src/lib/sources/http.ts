import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { ResolvedHttp } from './config';
import { csvReading, select, type FileReading } from './files';
import { allowedBy, bareHost, isPrivateAddress } from './net';
import { SourceError } from './system';

/**
 * Reads an HTTP source declared in sources.json. Deliberately narrow: GET only, no redirects (a
 * 3xx could point anywhere), a timeout, a size cap, and a DNS lookup that refuses any public
 * address so the allow-list cannot be sidestepped by what a local name resolves to. The secret of
 * "auth" is read from the environment at each request and never appears in a message.
 */

export const DEFAULT_TIMEOUT_S = 10;
export const DEFAULT_MAX_BYTES = 1024 * 1024;

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
export type Lookup = (hostname: string, options: LookupOptions, callback: LookupCallback) => void;

export interface HttpDeps {
  env: Record<string, string | undefined>;
  lookup: Lookup;
}

const defaults: HttpDeps = {
  env: process.env,
  lookup: (hostname, options, callback) => dnsLookup(hostname, { ...options, all: true }, callback as never),
};

/** Wraps a resolver so that every address it returns must be private; one public address fails the lookup. */
export function guardedLookup(resolve: Lookup): Lookup {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, result) => {
      if (error) return callback(error, '');
      const addresses = result as LookupAddress[];
      const bad = addresses.find((a) => !isPrivateAddress(a.address));
      if (bad || !addresses.length) {
        return callback(Object.assign(new Error(bad ? 'resolves to an address outside the local network' : 'no address'), { code: 'EPUBLIC' }), '');
      }
      if (options.all) return callback(null, addresses);
      return callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
}

function fail(source: ResolvedHttp, reason: string): SourceError {
  return new SourceError(`${source.display}: ${reason}`);
}

/** Fetches the body as a Buffer, or fails with a message that names neither the query string nor any header. */
export function httpGet(source: ResolvedHttp, deps: Partial<HttpDeps> = {}): Promise<Buffer> {
  const { env, lookup } = { ...defaults, ...deps };
  const url = new URL(source.url);
  // Checked again here, not only at load: a config object can also be built by hand.
  if (!allowedBy(url, source.hosts)) return Promise.reject(fail(source, 'host is not in the allow-list'));
  const host = bareHost(url.hostname);
  if (isIP(host) && !isPrivateAddress(host)) return Promise.reject(fail(source, 'address outside the local network'));
  const headers: Record<string, string> = { accept: 'application/json, text/csv, text/plain;q=0.9, */*;q=0.1', 'user-agent': 'board-ai' };
  if (source.auth) {
    const secret = env[source.auth.env];
    if (!secret) return Promise.reject(fail(source, `environment variable ${source.auth.env} is not set`));
    if (/[\r\n]/.test(secret)) return Promise.reject(fail(source, `environment variable ${source.auth.env} holds a line break`));
    headers[source.auth.header] = `${source.auth.prefix ?? ''}${secret}`;
  }
  const max = source.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = (source.timeout ?? DEFAULT_TIMEOUT_S) * 1000;
  const client = url.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (error: SourceError | null, body?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(body!);
    };
    const request = client.request(url, { method: 'GET', headers, agent: false, lookup: guardedLookup(lookup) as never }, (response) => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        response.resume();
        return done(fail(source, `redirect not followed (HTTP ${status})`));
      }
      if (status < 200 || status >= 300) {
        response.resume();
        return done(fail(source, `HTTP ${status}`));
      }
      const declared = Number(response.headers['content-length']);
      if (Number.isFinite(declared) && declared > max) {
        response.destroy();
        return done(fail(source, `response larger than ${max} bytes`));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > max) {
          response.destroy();
          done(fail(source, `response larger than ${max} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => done(null, Buffer.concat(chunks)));
      response.on('error', (error: NodeJS.ErrnoException) => done(fail(source, error.code ?? 'connection error')));
    });
    const timer = setTimeout(() => {
      done(fail(source, `no answer within ${timeoutMs / 1000} s`));
      request.destroy();
    }, timeoutMs);
    // Node's own messages may quote the host; the code alone is enough and never carries a header.
    request.on('error', (error: NodeJS.ErrnoException) => done(fail(source, error.code === 'EPUBLIC' ? error.message : (error.code ?? 'request failed'))));
    request.end();
  });
}

/** Fetches and parses an HTTP source into the same reading a file source gives. */
export async function readHttpSource(source: ResolvedHttp, deps: Partial<HttpDeps> = {}): Promise<FileReading> {
  const body = await httpGet(source, deps);
  switch (source.parse) {
    case 'json': {
      let json: unknown;
      try {
        json = JSON.parse(body.toString('utf8'));
      } catch {
        throw fail(source, 'the response is not valid JSON');
      }
      return { kind: 'json', value: source.select ? select(json, source.select) : json };
    }
    case 'text':
      return { kind: 'text', value: body.toString('utf8') };
    case 'csv':
      return csvReading(body.toString(source.encoding ?? 'utf8'), source, source.display);
  }
}
