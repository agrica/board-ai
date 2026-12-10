/*
 * Board AI service worker: lets an installed board open while the local server is down.
 * - Pages (navigations): network first, so a reachable server always wins; the cached copy is the fallback.
 * - /_next/static: cache first; those files are content-hashed and never change under the same name.
 * - The icon and the manifest: served from cache, refreshed in the background.
 * - /api/* is never touched: streams, MCP and actions must always reach the server or fail visibly.
 * The board data itself is kept by the page in IndexedDB (src/components/board/offline-cache.ts), not here.
 */
const CACHE = 'board-ai-shell-v1';
const SHELL = ['/', '/icon.svg', '/manifest.webmanifest'];

/** Which strategy handles a request; 'none' leaves it to the network as if there were no worker. */
function strategyFor(request) {
  if (request.method !== 'GET') return 'none';
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return 'none';
  if (url.pathname.startsWith('/_next/static/')) return 'static';
  if (request.mode === 'navigate') return 'page';
  if (SHELL.includes(url.pathname)) return 'asset';
  return 'none';
}

async function put(request, response) {
  // Only complete, same-origin answers: an error page or a redirect must not become the offline copy.
  if (response.ok && response.type === 'basic') {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

async function networkFirst(request) {
  try {
    return await put(request, await fetch(request));
  } catch (error) {
    const cached = (await caches.match(request)) ?? (await caches.match(request, { ignoreSearch: true })) ?? (await caches.match('/'));
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request) {
  return (await caches.match(request)) ?? put(request, await fetch(request));
}

async function staleWhileRevalidate(request) {
  const cached = await caches.match(request);
  const fresh = fetch(request).then((response) => put(request, response));
  if (!cached) return fresh;
  fresh.catch(() => {});
  return cached;
}

const HANDLERS = { page: networkFirst, static: cacheFirst, asset: staleWhileRevalidate };

self.addEventListener('install', (event) => {
  // A shell that fails to precache (server restarting) is filled in later by the page handler.
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const strategy = strategyFor(event.request);
  if (strategy !== 'none') event.respondWith(HANDLERS[strategy](event.request));
});
