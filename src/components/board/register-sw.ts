'use client';

/**
 * Registers public/sw.js in production builds only. In development the dev server rewrites chunks under stable
 * names, which a cache-first worker would keep serving stale, so any worker left by an earlier production run on
 * the same origin is removed instead.
 */
export async function registerServiceWorker(isProduction = process.env.NODE_ENV === 'production'): Promise<void> {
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
