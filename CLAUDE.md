# board-ai

Local information board driven over MCP. Stack: Next.js 16.5, React 19.3, TypeScript 7, oxlint, Astryx (@astryxdesign/core), MCP TypeScript SDK v2 (@modelcontextprotocol/server, spec 2026-07-28).

- Dev server: `pnpm dev` on http://127.0.0.1:3333 (loopback only). The board's MCP endpoint is `/api/mcp` (Streamable HTTP), registered in `.mcp.json` as `board`.
- Checks: `pnpm typecheck` (tsc 7) and `pnpm lint` (oxlint).
- Look up Astryx components with `pnpm astryx component <Name>` before using one.

@AGENTS.md
