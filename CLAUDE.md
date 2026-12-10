# board-ai

Local information board driven over MCP. Stack: Next.js, React, TypeScript, oxlint, Vitest, Astryx (@astryxdesign/core), KaTeX, recharts and the MCP TypeScript SDK (@modelcontextprotocol/server); the exact versions are in package.json. This Next.js differs from older ones: read node_modules/next/dist/docs/ before relying on an API.

- Dev server: `pnpm dev` on http://127.0.0.1:3333 (loopback only). The board's MCP endpoint is `/api/mcp` (Streamable HTTP), registered in `.mcp.json` as `board`. Never bind 3333 from tests or scripts (the smoke test uses `SMOKE_PORT`, default 3398, and refuses a port that already answers). `pnpm build` and `pnpm test:e2e` can run while `pnpm dev` does: `next dev` writes to `.next/dev`.
- Checks: `pnpm check` (typecheck, lint, tests). CI runs `pnpm test:coverage`, which enforces coverage thresholds, then builds the release and runs `scripts/smoke.sh` on it.
- Look up Astryx components with `pnpm astryx component <Name>` before using one.
- Language: interface text and README in French; code, comments, MCP tool descriptions, schema describe() strings and skills/ in English (models read them). UI strings live in `src/lib/i18n/messages.ts` (fr default, en; `?lang=` or Accept-Language), read with `useMessages()`; numbers and dates through `formatters(locale)` in `src/lib/i18n/format.ts`.
- Local state: boards in `data/boards/*.json` (`BOARD_DATA_DIR`), version history in `data/history.sqlite` (`BOARD_HISTORY_DB`), user-written automation config in `data/sources.json` (`BOARD_SOURCES`). Tests use `src/test/fresh-store.ts` so they never touch these.
- Map: card schemas `src/lib/board/schema.ts`, store facade `src/lib/board/store.ts` over `src/lib/board/store/` (io, watch, mutate, ops), history `src/lib/board/history.ts`, MCP tools `src/lib/mcp/server.ts`, sources runner `src/lib/sources/`, LAN mirror `src/lib/mirror/`, workspaces `src/lib/workspaces/`, CLI and git hooks `scripts/board.mjs` + `scripts/lib/*.mjs` (`scripts/package-release.mjs` copies `scripts/lib/` and `scripts/bin/` into the release; any other file the CLI reads must be added there), npx launcher `scripts/bin/`, release smoke test `scripts/smoke.sh`, card renderers `src/components/board/`.
- When a tool, card type or limit changes, update `skills/board-display/` (SKILL.md table, card-types.md examples, which `src/lib/board/schema.test.ts` validates; recipes.md and integrations.md, whose JSON examples `src/lib/board/skill-docs.test.ts` validates) and the README.
- E2E (`pnpm test:e2e`, port 3399) includes an axe-core audit (`e2e/a11y.spec.ts`, `pnpm test:a11y`) that fails on serious or critical violations; exclusions only for third-party markup, documented in that file.

@AGENTS.md
