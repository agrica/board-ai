import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

/** public/sw.js is a plain script served as is: run it against fake worker globals. */
const code = readFileSync(fileURLToPath(new URL('../../../public/sw.js', import.meta.url)), 'utf8');
const ORIGIN = 'http://127.0.0.1:3333';

type Listener = (event: unknown) => void;

class FakeCache {
  entries = new Map<string, Response>();
  async put(request: Request | string, response: Response) {
    this.entries.set(typeof request === 'string' ? request : request.url, response);
  }
  async addAll(urls: string[]) {
    for (const url of urls) this.entries.set(new URL(url, ORIGIN).href, new Response(url));
  }
}

function worker(fetchImpl: (request: Request) => Promise<Response>) {
  const listeners = new Map<string, Listener>();
  const stores = new Map<string, FakeCache>();
  const caches = {
    open: async (name: string) => {
      let cache = stores.get(name);
      if (!cache) stores.set(name, (cache = new FakeCache()));
      return cache;
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (wanted: Request | string, options?: { ignoreSearch?: boolean }) => {
      const url = new URL(typeof wanted === 'string' ? wanted : wanted.url, ORIGIN);
      for (const cache of stores.values()) {
        for (const [key, response] of cache.entries) {
          const cached = new URL(key);
          if (cached.href === url.href || (options?.ignoreSearch && cached.pathname === url.pathname)) return response.clone();
        }
      }
      return undefined;
    },
  };
  const self = {
    location: new URL(ORIGIN),
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    skipWaiting: vi.fn<() => Promise<void>>(async () => {}),
    clients: { claim: vi.fn<() => Promise<void>>(async () => {}) },
  };
  const fetch = vi.fn<(request: Request) => Promise<Response>>(fetchImpl);
  new Function('self', 'caches', 'fetch', code)(self, caches, fetch);

  /** Dispatches a fetch event; resolves the response the worker gave, or null when it let the request through. */
  async function request(url: string, init: { method?: string; mode?: RequestMode } = {}): Promise<Response | null> {
    const req = new Request(new URL(url, ORIGIN), { method: init.method ?? 'GET' });
    Object.defineProperty(req, 'mode', { value: init.mode ?? 'cors' });
    let answer: Promise<Response> | null = null;
    listeners.get('fetch')?.({ request: req, respondWith: (response: Promise<Response>) => (answer = response) });
    return answer;
  }

  async function lifecycle(type: 'install' | 'activate') {
    let done: Promise<unknown> = Promise.resolve();
    listeners.get(type)?.({ waitUntil: (promise: Promise<unknown>) => (done = promise) });
    await done;
  }

  return { request, lifecycle, stores, fetch, self };
}

const ok = (body: string, type: ResponseType = 'basic') => {
  const response = new Response(body, { status: 200 });
  Object.defineProperty(response, 'type', { value: type });
  return response;
};

let online = true;
beforeEach(() => {
  online = true;
});
const network = async (request: Request) => {
  if (!online) throw new TypeError('Failed to fetch');
  return ok(`fresh ${new URL(request.url).pathname}`);
};

describe('service worker', () => {
  it('precaches the shell, takes over at once and drops old caches', async () => {
    const sw = worker(network);
    sw.stores.set('old', new FakeCache());
    await sw.lifecycle('install');
    expect([...(sw.stores.get('board-ai-shell-v1')?.entries.keys() ?? [])]).toEqual([`${ORIGIN}/`, `${ORIGIN}/icon.svg`, `${ORIGIN}/manifest.webmanifest`]);
    expect(sw.self.skipWaiting).toHaveBeenCalled();
    await sw.lifecycle('activate');
    expect([...sw.stores.keys()]).toEqual(['board-ai-shell-v1']);
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });

  it('never touches the API, other origins or non-GET requests', async () => {
    const sw = worker(network);
    expect(await sw.request('/api/boards/main/stream')).toBeNull();
    expect(await sw.request('/api/mcp', { method: 'POST' })).toBeNull();
    expect(await sw.request('https://example.com/x.js')).toBeNull();
    expect(await sw.request('/b/main', { method: 'POST', mode: 'navigate' })).toBeNull();
    expect(await sw.request('/some/data.json')).toBeNull();
  });

  it('serves pages from the network first, and from the cache when the server is down', async () => {
    const sw = worker(network);
    expect(await (await sw.request('/b/main?q=api', { mode: 'navigate' }))?.text()).toBe('fresh /b/main');
    online = false;
    expect(await (await sw.request('/b/main?q=api', { mode: 'navigate' }))?.text()).toBe('fresh /b/main');
    expect(await (await sw.request('/b/main?present=1', { mode: 'navigate' }))?.text()).toBe('fresh /b/main');
    await expect(sw.request('/b/other', { mode: 'navigate' })).rejects.toThrow('Failed to fetch');
  });

  it('falls back to the cached home page for a page never visited', async () => {
    const sw = worker(network);
    await sw.lifecycle('install');
    online = false;
    expect(await (await sw.request('/b/never', { mode: 'navigate' }))?.text()).toBe('/');
  });

  it('does not keep error pages or opaque answers', async () => {
    const sw = worker(async () => new Response('down', { status: 503 }));
    await sw.request('/b/main', { mode: 'navigate' }).then((r) => r?.text());
    expect(sw.stores.get('board-ai-shell-v1')?.entries.size ?? 0).toBe(0);
  });

  it('serves hashed static files from the cache first', async () => {
    const sw = worker(network);
    expect(await (await sw.request('/_next/static/chunks/a.js'))?.text()).toBe('fresh /_next/static/chunks/a.js');
    online = false;
    expect(await (await sw.request('/_next/static/chunks/a.js'))?.text()).toBe('fresh /_next/static/chunks/a.js');
    expect(sw.fetch).toHaveBeenCalledTimes(1);
  });

  it('serves the icon from the cache while refreshing it', async () => {
    const sw = worker(network);
    expect(await (await sw.request('/icon.svg'))?.text()).toBe('fresh /icon.svg');
    online = false;
    expect(await (await sw.request('/icon.svg'))?.text()).toBe('fresh /icon.svg');
  });

  it('installs even when the shell cannot be fetched', async () => {
    vi.spyOn(FakeCache.prototype, 'addAll').mockRejectedValue(new TypeError('Failed to fetch'));
    const sw = worker(network);
    await sw.lifecycle('install');
    expect(sw.self.skipWaiting).toHaveBeenCalled();
    expect(sw.stores.get('board-ai-shell-v1')?.entries.size).toBe(0);
  });
});

type FakeClient = { url: string; focus: Mock<() => Promise<FakeClient>>; navigate: Mock<(url: string) => Promise<FakeClient>>; postMessage: Mock<(message: unknown) => void> };

function windowClient(path: string, { controlled = true } = {}): FakeClient {
  const client: FakeClient = {
    url: new URL(path, ORIGIN).href,
    focus: vi.fn<() => Promise<FakeClient>>(async () => client),
    navigate: vi.fn<(url: string) => Promise<FakeClient>>(async () => (controlled ? client : Promise.reject(new TypeError('not controlled')))),
    postMessage: vi.fn<(message: unknown) => void>(),
  };
  return client;
}

/** Runs the worker with a fake clients API and clicks a notification carrying data. */
async function clickNotification(windows: FakeClient[], data: unknown) {
  const listeners = new Map<string, Listener>();
  const openWindow = vi.fn<(url: string) => Promise<null>>(async () => null);
  const matchAll = vi.fn<(options: unknown) => Promise<FakeClient[]>>(async () => windows);
  const self = { location: new URL(ORIGIN), addEventListener: (type: string, listener: Listener) => listeners.set(type, listener), clients: { matchAll, openWindow, claim: vi.fn<() => Promise<void>>() } };
  new Function('self', 'caches', 'fetch', code)(self, {}, vi.fn<() => void>());
  const close = vi.fn<() => void>();
  let done: Promise<unknown> = Promise.resolve();
  listeners.get('notificationclick')?.({ notification: { data, close }, waitUntil: (promise: Promise<unknown>) => (done = promise) });
  await done;
  return { openWindow, matchAll, close };
}

describe('notification clicks', () => {
  it('focuses a window already on the board and lets the page navigate', async () => {
    const other = windowClient('/');
    const board = windowClient('/b/main?q=x');
    const { openWindow, matchAll, close } = await clickNotification([other, board], { url: '/b/main?only=issues#card-a' });
    expect(close).toHaveBeenCalled();
    expect(matchAll).toHaveBeenCalledWith({ type: 'window', includeUncontrolled: true });
    expect(board.focus).toHaveBeenCalled();
    expect(board.postMessage).toHaveBeenCalledWith({ type: 'board-ai:open', href: '/b/main?only=issues#card-a' });
    expect(other.focus).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('navigates another app window, skipping one the worker does not control', async () => {
    const stranger = windowClient('/b/x', { controlled: false });
    const home = windowClient('/');
    const { openWindow } = await clickNotification([stranger, home], { url: '/b/main?only=issues' });
    expect(home.navigate).toHaveBeenCalledWith('/b/main?only=issues');
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('opens a window when none is open, and never leaves the origin', async () => {
    expect((await clickNotification([], { url: '/b/main' })).openWindow).toHaveBeenCalledWith('/b/main');
    expect((await clickNotification([], { url: 'https://example.com/x' })).openWindow).toHaveBeenCalledWith('/');
    expect((await clickNotification([], { url: '//example.com/x' })).openWindow).toHaveBeenCalledWith('/');
    expect((await clickNotification([], null)).openWindow).toHaveBeenCalledWith('/');
  });
});
