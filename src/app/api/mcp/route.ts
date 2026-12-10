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

// One handler per process (kept across dev hot reloads); it builds a fresh McpServer per request.
const g = globalThis as typeof globalThis & { __boardMcp?: McpHttpHandler };
const handler = (g.__boardMcp ??= createMcpHandler(() => createBoardServer(), {
  onerror: (error) => console.error('[board] mcp:', error.message),
}));

async function serve(request: Request): Promise<Response> {
  // Loopback only: the Host check stops DNS rebinding, the Origin check stops other web pages.
  const rejected =
    hostHeaderValidationResponse(request, localhostAllowedHostnames()) ??
    originValidationResponse(request, localhostAllowedOrigins());
  return rejected ?? handler.fetch(request);
}

export { serve as GET, serve as POST, serve as DELETE };
