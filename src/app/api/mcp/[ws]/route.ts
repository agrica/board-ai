import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
  type McpHttpHandler,
} from '@modelcontextprotocol/server';
import { inWorkspace } from '@/lib/board/workspace';
import { createBoardServer } from '@/lib/mcp/server';
import { findWorkspace } from '@/lib/workspaces/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * /api/mcp/<workspace>: the same tools as /api/mcp, every one of them working in that workspace's
 * folder (boards, cache, history keys, page URLs). The workspace must be listed in the user's
 * workspaces.json; nothing here can create one. One handler per workspace, so protocol sessions
 * never cross from one workspace to another. Resource change notifications are not wired here
 * (only on /api/mcp); clients re-read resources instead.
 */
const g = globalThis as typeof globalThis & { __boardMcpWorkspaces?: Map<string, McpHttpHandler>; __boardMcpFactory?: typeof createBoardServer };
g.__boardMcpFactory ??= createBoardServer;
const handlers = (g.__boardMcpWorkspaces ??= new Map());

async function serve(request: Request, { params }: { params: Promise<{ ws: string }> }): Promise<Response> {
  const rejected =
    hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
    originValidationResponse(request, localhostAllowedOrigins());
  if (rejected) return rejected;
  const { ws } = await params;
  const workspace = findWorkspace(ws);
  if (!workspace) {
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32_001, message: 'Unknown workspace "' + ws + '": workspaces are declared in data/workspaces.json by the user.' } }, { status: 404 });
  }
  let handler = handlers.get(ws);
  if (!handler) {
    handler = createMcpHandler(() => (g.__boardMcpFactory ?? createBoardServer)(), { onerror: (error) => console.error('[board] mcp ' + ws + ':', error.message) });
    handlers.set(ws, handler);
  }
  // Tool calls run inside handler.fetch, so they inherit the workspace context.
  return inWorkspace(workspace, () => handler.fetch(request));
}

export { serve as GET, serve as POST, serve as DELETE };
