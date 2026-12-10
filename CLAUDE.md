# board-ai

Local information board driven over MCP. Stack: Next.js, React, TypeScript, oxlint, Vitest, Astryx (@astryxdesign/core), KaTeX, recharts and the MCP TypeScript SDK (@modelcontextprotocol/server); the exact versions are in package.json. This Next.js differs from older ones: read node_modules/next/dist/docs/ before relying on an API.

- Dev server: `pnpm dev` on http://127.0.0.1:3333 (loopback only). The board's MCP endpoint is `/api/mcp` (Streamable HTTP), registered in `.mcp.json` as `board`. Never bind 3333 from tests or scripts (`SMOKE_PORT` for the smoke test). `pnpm build` and `pnpm test:e2e` can run while `pnpm dev` does: `next dev` writes to `.next/dev`.
- Checks: `pnpm check` (typecheck, lint, tests). CI runs `pnpm test:coverage`, which enforces coverage thresholds, then builds the release and runs `scripts/smoke.sh` on it.
- Look up Astryx components with `pnpm astryx component <Name>` before using one.
- Language: interface text and README in French; code, comments, MCP tool descriptions, schema describe() strings and skills/ in English (models read them).
- Local state: boards in `data/boards/*.json` (`BOARD_DATA_DIR`), version history in `data/history.sqlite` (`BOARD_HISTORY_DB`), user-written automation config in `data/sources.json` (`BOARD_SOURCES`). Tests use `src/test/fresh-store.ts` so they never touch these.
- Map: card schemas `src/lib/board/schema.ts`, store and history `src/lib/board/`, MCP tools `src/lib/mcp/server.ts`, sources runner `src/lib/sources/`, CLI and git hooks `scripts/board.mjs`, card renderers `src/components/board/`.
- When a tool, card type or limit changes, update `skills/board-display/` (SKILL.md table, card-types.md examples, which `src/lib/board/schema.test.ts` validates) and the README.

@AGENTS.md
