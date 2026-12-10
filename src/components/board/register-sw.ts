'use client';

import { protocolTarget } from '@/app/open/protocol';

/** launchQueue (Chromium, installed apps): not in the TypeScript DOM library yet. */
type LaunchParams = { targetURL?: string };
type LaunchQueue = { setConsumer(consumer: (params: LaunchParams) => void): void };

/**
 * Where a launch of the installed app should land, as a same-origin path, or null to stay put. A web+board: link
 * arrives as /open?url=...: resolved here so the focused window goes straight to the board.
 */
export function launchTarget(targetURL: string | undefined, origin: string): string | null {
  if (!targetURL) return null;
  let url: URL;
  try {
    url = new URL(targetURL);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  if (url.pathname === '/open') return protocolTarget(url.searchParams.get('url')) ?? '/';
  return url.pathname + url.search + url.hash;
}

/**
 * With launch_handler focus-existing (src/app/manifest.ts), opening the app again (a Start menu shortcut, a
 * web+board: link) focuses the window already open instead of starting another, and hands it the launch URL here.
 * A fresh window already shows that URL, so only a different one navigates.
 */
export function followLaunches(win: Window & { launchQueue?: LaunchQueue } = window): void {
  win.launchQueue?.setConsumer((params) => {
    const target = launchTarget(params.targetURL, win.location.origin);
    const here = win.location.pathname + win.location.search + win.location.hash;
    if (target !== null && target !== here) win.location.assign(target);
  });
}

/**
 * Registers public/sw.js in production builds only. In development the dev server rewrites chunks under stable
 * names, which a cache-first worker would keep serving stale, so any worker left by an earlier production run on
 * the same origin is removed instead. Also starts following app launches (followLaunches), once per page load.
 */
export async function registerServiceWorker(isProduction = process.env.NODE_ENV === 'production'): Promise<void> {
  if (typeof window !== 'undefined') followLaunches();
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    if (isProduction) {
      // updateViaCache 'none': the browser checks sw.js itself on every load instead of trusting its HTTP cache.
      await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
      return;
    }
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.map((registration) => registration.unregister()));
  } catch {
    // Refused (insecure context, privacy mode): the board works the same, only without offline pages.
  }
}
