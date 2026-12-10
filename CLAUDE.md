# board-ai

Local information board driven over MCP. Stack: Next.js, React, TypeScript, oxlint, Vitest, Astryx (@astryxdesign/core) and the MCP TypeScript SDK (@modelcontextprotocol/server); the exact versions are in package.json. This Next.js differs from older ones: read node_modules/next/dist/docs/ before relying on an API.

- Dev server: `pnpm dev` on http://127.0.0.1:3333 (loopback only). The board's MCP endpoint is `/api/mcp` (Streamable HTTP), registered in `.mcp.json` as `board`.
- Checks: `pnpm check` (typecheck, lint, tests). CI runs `pnpm test:coverage`, which enforces coverage thresholds.
- Look up Astryx components with `pnpm astryx component <Name>` before using one.
- Language: interface text and README in French; code, comments, MCP tool descriptions, schema describe() strings and skills/ in English (models read them).

@AGENTS.md
