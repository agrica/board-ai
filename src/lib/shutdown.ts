/**
 * The app's part of a clean shutdown: hooks that the board-ai launcher (scripts/lib/shutdown.mjs)
 * runs after the HTTP server stopped, before the process exits. They live on globalThis under a
 * shared symbol because the launcher runs outside the server bundle. Registered once per server
 * from instrumentation.ts; plain `next start` / `next dev` never call them (Next handles its
 * own signals there), and an exit without them loses nothing that was committed.
 */
import { closeHistory } from '@/lib/board/history';
import { stopMirror } from '@/lib/mirror/server';
import { stopSources } from '@/lib/sources/runner';

/** Same symbol as SHUTDOWN_HOOKS in scripts/lib/shutdown.mjs. */
const KEY = Symbol.for('board-ai.shutdown');
const g = globalThis as typeof globalThis & { [KEY]?: Map<string, () => unknown> };

/** Stops the sources runner (timers, file watchers) and the LAN mirror, then stores queued history saves and closes the database. */
export async function shutdownApp(): Promise<void> {
  await Promise.allSettled([stopSources(), stopMirror()]);
  closeHistory();
}

/** Registers shutdownApp for the launcher; a second call (dev reload) replaces it. */
export function registerShutdown(): void {
  (g[KEY] ??= new Map()).set('board', shutdownApp);
}
