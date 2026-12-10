import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
  type McpHttpHandler,
} from '@modelcontextprotocol/server';
import { createBoardServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One handler per process: it holds protocol state (event bus, legacy sessions) that must survive
// dev hot reloads. The factory goes through a global that each reload refreshes, so edits to the
// tools take effect without a restart.
const g = globalThis as typeof globalThis & { __boardMcp?: McpHttpHandler; __boardMcpFactory?: typeof createBoardServer };
g.__boardMcpFactory = createBoardServer;
const handler = (g.__boardMcp ??= createMcpHandler(() => g.__boardMcpFactory!(), {
  onerror: (error) => console.error('[board] mcp:', error.message),
}));

async function serve(request: Request): Promise<Response> {
  // Defense in depth: proxy.ts applies the same loopback rule to every route, but this check keeps
  // the only write endpoint safe if the proxy matcher changes.
  const rejected =
    hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
    originValidationResponse(request, localhostAllowedOrigins());
  return rejected ?? handler.fetch(request);
}

export { serve as GET, serve as POST, serve as DELETE };
