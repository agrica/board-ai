import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
  type McpHttpHandler,
} from '@modelcontextprotocol/server';
import { subscribeAllFeedback } from '@/lib/board/feedback';
import { listBoards, subscribeAll } from '@/lib/board/store';
import { createBoardServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One handler per process: it holds protocol state (event bus, legacy sessions) that must survive
// dev hot reloads. The factory goes through a global that each reload refreshes, so edits to the
// tools take effect without a restart.
const WATCH = Symbol.for('board-ai.mcp-watch');
const g = globalThis as typeof globalThis & {
  __boardMcp?: McpHttpHandler;
  __boardMcpFactory?: typeof createBoardServer;
  [WATCH]?: () => void;
};
g.__boardMcpFactory = createBoardServer;
const handler = (g.__boardMcp ??= createMcpHandler(() => g.__boardMcpFactory!(), {
  onerror: (error) => console.error('[board] mcp:', error.message),
}));

/**
 * Resource notifications for clients listening with subscriptions/listen: board://<id> and its
 * Markdown view on every change, board://<id>/feedback when the user acknowledges something, and
 * the resource list when a board appears or disappears. Re-wired on each module load (dev hot
 * reload, tests with a fresh store), dropping the previous wiring so no change is announced twice.
 */
function watchBoards(notify: McpHttpHandler['notify']) {
  g[WATCH]?.();
  const known = new Set<string>();
  listBoards()
    .then((boards) => boards.forEach((b) => known.add(b.id)))
    .catch(() => {});
  const offBoards = subscribeAll((id, board) => {
    notify.resourceUpdated('board://' + id);
    notify.resourceUpdated('board://' + id + '/markdown');
    if (board && !known.has(id)) {
      known.add(id);
      notify.resourcesChanged();
    } else if (!board && known.delete(id)) notify.resourcesChanged();
  });
  // Workspace boards ("<workspace>/<id>") are not resources of this endpoint.
  const offFeedback = subscribeAllFeedback((id) => !id.includes('/') && notify.resourceUpdated('board://' + id + '/feedback'));
  g[WATCH] = () => {
    offBoards();
    offFeedback();
  };
}
watchBoards(handler.notify);

async function serve(request: Request): Promise<Response> {
  // Defense in depth: proxy.ts applies the same loopback rule to every route, but this check keeps
  // the only write endpoint safe if the proxy matcher changes.
  const rejected =
    hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
    originValidationResponse(request, localhostAllowedOrigins());
  return rejected ?? handler.fetch(request);
}

export { serve as GET, serve as POST, serve as DELETE };
