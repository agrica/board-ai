import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { exportCss } from '@/lib/board/export-css';
import { toHtml } from '@/lib/board/export-html';
import { getBoard, subscribe } from '@/lib/board/store';
import { loadMirror, mirrorFile, type MirrorConfigT } from './config';

/**
 * The LAN mirror: a second, minimal HTTP listener (not Next.js) for other devices of the home
 * network, e.g. a tablet on the wall. It answers GET (and HEAD) only, for exactly two paths per
 * listed board: /b/<id> (the read-only page, the same markup as the HTML export) and
 * /b/<id>/events (an SSE stream that only says "changed"). Everything else is a 404: the MCP
 * endpoint, the board list, history, feedback, answers and every /api route are not routed here
 * at all, and no request body is ever read. The main server stays on 127.0.0.1, untouched.
 */

export const COOKIE = 'board_mirror';
const COOKIE_MAX_AGE = 30 * 24 * 3600;
const MAX_STREAMS = 64;
const HEARTBEAT_MS = 25_000;
const PATH = /^\/b\/([a-z0-9][a-z0-9_-]{0,63})(\/events)?$/;

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Constant-time token check: both sides are hashed first so their lengths always match. */
export function tokenMatches(given: string | null | undefined, token: string): boolean {
  if (!given) return false;
  return timingSafeEqual(digest(given), digest(token));
}

export function cookieValue(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function text(res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}) {
  res.writeHead(status, { ...BASE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8', "Content-Security-Policy": "default-src 'none'", ...extra });
  res.end(body);
}

export interface Mirror {
  server: Server;
  /** Base URLs other devices can open (with the token), one per board and address. */
  urls: string[];
  close(): Promise<void>;
}

/**
 * Builds the request handler for a config. Exported for tests; startMirror wires it to a listener.
 * css is read once (the Astryx stylesheet inlined in every page).
 */
export function mirrorHandler(config: MirrorConfigT, css = exportCss()) {
  const allowed = new Set(config.boards);
  const streams = new Set<ServerResponse>();
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    // Methods first, before any routing: a write can never reach a handler, whatever its path.
    if (req.method !== 'GET' && req.method !== 'HEAD') return text(res, 405, 'Lecture seule.', { Allow: 'GET, HEAD' });
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://mirror.invalid');
    } catch {
      return text(res, 400, 'Requête invalide.');
    }
    const match = PATH.exec(url.pathname);
    if (!match) return text(res, 404, 'Introuvable.');
    const [, id, events] = match as unknown as [string, string, string | undefined];
    // The token is checked before the list of published boards: otherwise a guest without it could
    // tell a listed id (401) from an unlisted one (404) and learn which boards exist.
    const given = url.searchParams.get('k');
    if (given !== null) {
      if (!tokenMatches(given, config.token)) return text(res, 401, 'Lien invalide : demandez un nouveau lien.');
      if (!allowed.has(id)) return text(res, 404, 'Introuvable.');
      // Trade the token in the URL for a cookie and drop it from the address bar and history.
      return text(res, 303, 'Redirection…', {
        Location: url.pathname,
        'Set-Cookie': COOKIE + '=' + config.token + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + COOKIE_MAX_AGE,
      });
    }
    if (!tokenMatches(cookieValue(req.headers.cookie, COOKIE), config.token)) return text(res, 401, 'Accès réservé : ouvrez le lien complet (avec ?k=…) affiché au démarrage du tableau.');
    if (!allowed.has(id)) return text(res, 404, 'Introuvable.');
    if (events) return stream(id!, req, res);
    let board;
    try {
      board = await getBoard(id!);
    } catch {
      return text(res, 503, 'Tableau illisible pour le moment.');
    }
    if (!board) return text(res, 404, 'Tableau introuvable.');
    const nonce = randomBytes(16).toString('base64');
    const html = toHtml(board, { css, live: { nonce, events: '/b/' + id + '/events' } });
    res.writeHead(200, {
      ...BASE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-" + nonce + "'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.end(req.method === 'HEAD' ? undefined : html);
  };

  /** "change" events carry the version only: the page fetches itself again, through the same checks. */
  function stream(id: string, req: IncomingMessage, res: ServerResponse) {
    if (streams.size >= MAX_STREAMS) return text(res, 429, 'Trop de connexions.', { 'Retry-After': '30' });
    res.writeHead(200, { ...BASE_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    if (req.method === 'HEAD') return res.end();
    streams.add(res);
    res.write('retry: 5000\n\n');
    const unsubscribe = subscribe(id, (board) => res.write('event: change\ndata: ' + (board?.version ?? 0) + '\n\n'));
    const beat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
    beat.unref();
    const end = () => {
      clearInterval(beat);
      unsubscribe();
      streams.delete(res);
    };
    req.on('close', end);
    res.on('error', end);
  }

  return Object.assign(handler, {
    /** Ends every open stream, so the listener can close. */
    endStreams: () => {
      for (const res of streams) res.end();
      streams.clear();
    },
  });
}

/** The addresses to print: the bound one, or every non-internal IPv4 address for a wildcard bind. */
export function lanAddresses(bind: string, interfaces = os.networkInterfaces()): string[] {
  if (bind !== '0.0.0.0' && bind !== '::') return [bind.includes(':') ? '[' + bind + ']' : bind];
  const out: string[] = [];
  for (const list of Object.values(interfaces)) for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) out.push(i.address);
  return out.length ? out : ['<adresse-de-cette-machine>'];
}

/** Starts a listener for a config; port 0 picks a free port (tests). */
export function listenMirror(config: MirrorConfigT, css?: string): Promise<Mirror> {
  const handler = mirrorHandler(config, css);
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000, maxHeaderSize: 8192 }, (req, res) => {
    handler(req, res).catch((error: Error) => {
      console.error('[board] mirror:', error.message);
      if (!res.headersSent) text(res, 500, 'Erreur.');
      else res.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.bind, () => {
      server.off('error', reject);
      server.on('error', (error) => console.error('[board] mirror:', error.message));
      const port = (server.address() as AddressInfo).port;
      const urls = lanAddresses(config.bind).flatMap((host) => config.boards.map((id) => 'http://' + host + ':' + port + '/b/' + id + '?k=' + config.token));
      resolve({
        server,
        urls,
        close: () =>
          new Promise<void>((done) => {
            handler.endStreams();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

const KEY = Symbol.for('board-ai.mirror');
const g = globalThis as typeof globalThis & { [KEY]?: Promise<Mirror | null> };

/** Starts the mirror once per process when mirror.json exists; logs why it did not start otherwise. */
export function ensureMirrorStarted(file = mirrorFile()): Promise<Mirror | null> {
  g[KEY] ??= (async () => {
    const config = await loadMirror(file);
    if (!config) return null;
    const mirror = await listenMirror(config);
    console.log('[board] LAN mirror (read-only) for ' + config.boards.join(', ') + ':\n' + mirror.urls.map((u) => '  ' + u).join('\n'));
    return mirror;
  })().catch((error: Error) => {
    console.error('[board] LAN mirror not started:', error.message);
    return null;
  });
  return g[KEY];
}

/** Stops the process-wide mirror (tests, clean shutdown). */
export async function stopMirror(): Promise<void> {
  const mirror = await g[KEY];
  g[KEY] = undefined;
  await mirror?.close();
}
