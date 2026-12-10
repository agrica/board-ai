/*
 * Board AI service worker: lets an installed board open while the local server is down.
 * - Pages (navigations): network first, so a reachable server always wins; the cached copy is the fallback.
 * - /_next/static: cache first; those files are content-hashed and never change under the same name.
 * - The icon and the manifest: served from cache, refreshed in the background.
 * - /api/* is never touched: streams, MCP and actions must always reach the server or fail visibly.
 * The board data itself is kept by the page in IndexedDB (src/components/board/offline-cache.ts), not here.
 * - Notifications (shown through this worker by src/components/board/use-notify.ts so they are native Windows
 *   notifications of the installed app): a click focuses the app window on the board, or opens one.
 */
// Type-checked by tsconfig.sw.json (lib webworker). TypeScript gives a worker script's `self` the type
// WorkerGlobalScope, whatever kind of worker it is; this file is only ever registered as a service worker.
// The two types do not overlap enough for a direct conversion, hence the step through unknown.
const sw = /** @type {ServiceWorkerGlobalScope} */ (/** @type {unknown} */ (self));
const CACHE = 'board-ai-shell-v1';
const SHELL = ['/', '/icon.svg', '/manifest.webmanifest'];

/**
 * Which strategy handles a request; 'none' leaves it to the network as if there were no worker.
 * @param {Request} request
 */
function strategyFor(request) {
  if (request.method !== 'GET') return 'none';
  const url = new URL(request.url);
  if (url.origin !== sw.location.origin || url.pathname.startsWith('/api/')) return 'none';
  if (url.pathname.startsWith('/_next/static/')) return 'static';
  if (request.mode === 'navigate') return 'page';
  if (SHELL.includes(url.pathname)) return 'asset';
  return 'none';
}

/**
 * @param {Request} request
 * @param {Response} response
 */
async function put(request, response) {
  // Only complete, same-origin answers: an error page or a redirect must not become the offline copy.
  if (response.ok && response.type === 'basic') {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  }
  return response;
}

/** @param {Request} request */
async function networkFirst(request) {
  try {
    return await put(request, await fetch(request));
  } catch (error) {
    const cached = (await caches.match(request)) ?? (await caches.match(request, { ignoreSearch: true })) ?? (await caches.match('/'));
    if (cached) return cached;
    throw error;
  }
}

/** @param {Request} request */
async function cacheFirst(request) {
  return (await caches.match(request)) ?? put(request, await fetch(request));
}

/** @param {Request} request */
async function staleWhileRevalidate(request) {
  const cached = await caches.match(request);
  const fresh = fetch(request).then((response) => put(request, response));
  if (!cached) return fresh;
  fresh.catch(() => {});
  return cached;
}

const HANDLERS = { page: networkFirst, static: cacheFirst, asset: staleWhileRevalidate };

sw.addEventListener('install', (event) => {
  // A shell that fails to precache (server restarting) is filled in later by the page handler.
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => {})
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => sw.clients.claim()),
  );
});

/**
 * The same-origin path a notification opens; anything else in its data falls back to the home page.
 * @param {unknown} data
 */
function notificationTarget(data) {
  const raw = typeof data === 'object' && data !== null && 'url' in data && typeof data.url === 'string' ? data.url : '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  const url = new URL(raw, sw.location.origin);
  return url.origin === sw.location.origin ? url.pathname + url.search + url.hash : '/';
}

/**
 * Focus first, then go to the board: a window already on that board gets a message (the page navigates without a
 * reload and keeps its live stream); another window of the app is navigated; with none, a new one opens.
 * @param {unknown} data
 */
async function openFromNotification(data) {
  const href = notificationTarget(data);
  const pathname = new URL(href, sw.location.origin).pathname;
  const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const same = windows.find((client) => new URL(client.url).pathname === pathname);
  if (same) {
    await same.focus();
    // Client.postMessage takes no target origin: the client is this worker's own origin by construction.
    // oxlint-disable-next-line unicorn/require-post-message-target-origin
    same.postMessage({ type: 'board-ai:open', href });
    return;
  }
  for (const client of windows) {
    try {
      const focused = await client.focus();
      if (await focused.navigate(href)) return;
    } catch {
      // Not controlled by this worker (navigate refuses) or gone: try the next one, then a new window.
    }
  }
  await sw.clients.openWindow(href);
}

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openFromNotification(event.notification.data));
});

sw.addEventListener('fetch', (event) => {
  const strategy = strategyFor(event.request);
  if (strategy !== 'none') event.respondWith(HANDLERS[strategy](event.request));
});
