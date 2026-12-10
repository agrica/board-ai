/**
 * Next.js calls register() once per server instance. The sources runner reads local files and
 * system metrics, so it only starts in the Node.js runtime, and only when sources.json exists.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { ensureSourcesStarted } = await import('./lib/sources/runner');
  // Never let a sources problem stop the server from starting.
  await ensureSourcesStarted().catch((error: unknown) => console.error('[board] sources: not started:', error));
}
