import 'server-only';
import path from 'node:path';
import { McpServer, ResourceNotFoundError, ResourceTemplate, type CallToolResult } from '@modelcontextprotocol/server';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import * as z from 'zod';
import pkg from '../../../package.json' with { type: 'json' };
import { cardPatchShape } from '@/lib/board/card-patch';
import { BoardSettings, CARD_TYPES, CardInput, Id, type BoardT } from '@/lib/board/schema';
import {
  applyBoard,
  BoardError,
  boardHistory,
  changesOf,
  clearBoard,
  configureBoard,
  deleteBoard,
  getBoard,
  listBoards,
  moveCards,
  patchCards,
  putCards,
  removeCards,
  restoreBoard,
  type CardPatchOp,
} from '@/lib/board/store';
import { HISTORY_LIMIT } from '@/lib/board/history';

// Tool results hand this URL to the model, so it must follow PORT when the release server is moved.
export const BOARD_URL = (process.env.BOARD_PUBLIC_URL ?? `http://127.0.0.1:${process.env.PORT ?? 3333}`).replace(/\/$/, '');
export const SKILLS_DIR = path.join(process.cwd(), 'skills');

const INSTRUCTIONS = `board-ai drives a local information board shown in the user's browser at ${BOARD_URL}.
Before building a board, load the "board-display" skill (skill://board-display/SKILL.md): it explains the card types, layout rules and local data recipes.
Typical flow: board_apply (title, sections and every card in one call) → board_patch_cards for live updates (field changes, or ops that append/upsert/remove rows, items, lines...). Every change appears instantly in the browser.
Write results are compact (version, changed card ids); board_get returns a summary unless you ask for mode "full" or for some cards. Pass expectedVersion to refuse writing over changes you have not seen. Every write keeps the previous version: board_history lists them, board_restore puts one back.`;

type SkillCatalog = Awaited<ReturnType<typeof loadSkills>>;
const g = globalThis as typeof globalThis & { __boardSkills?: Promise<SkillCatalog> };

/**
 * The skills catalog is scanned once per process in production. In dev it is rescanned on each
 * request so SKILL.md edits show up without a restart. A failed scan is not kept, so fixing the
 * folder is enough to recover.
 */
export function getSkills(): Promise<SkillCatalog> {
  if (process.env.NODE_ENV !== 'production') g.__boardSkills = undefined;
  g.__boardSkills ??= loadSkills(SKILLS_DIR, {
    onWarning: ({ path: p, message }) => console.error(`[board] skill ${p}: ${message}`),
  }).catch((error: unknown) => {
    g.__boardSkills = undefined;
    throw error;
  });
  return g.__boardSkills;
}

const boardUrl = (id: string) => `${BOARD_URL}/b/${id}`;

/** One short line for the model, then the data as compact JSON: results stay cheap to read. */
function ok(message: string, data?: unknown): CallToolResult {
  return { content: [{ type: 'text', text: data === undefined ? message : `${message}\n${JSON.stringify(data)}` }] };
}

const WriteResult = z.object({
  board: z.string(),
  url: z.string(),
  version: z.number().int(),
  changed: z.array(z.string()).describe('Ids of the cards added or modified by this write.'),
  removed: z.array(z.string()).optional(),
  cardCount: z.number().int(),
  warnings: z.array(z.string()).optional(),
});
type WriteResultT = z.infer<typeof WriteResult>;

/** The compact result of every write: what changed, never the whole card list. */
function written(message: string, board: BoardT, extraWarnings: string[] = []) {
  const changes = changesOf(board);
  const result: WriteResultT = {
    board: board.id,
    url: boardUrl(board.id),
    version: board.version,
    changed: (changes?.patch.upsert ?? []).map((c) => c.id),
    cardCount: board.cards.length,
  };
  const removed = changes?.patch.remove ?? [];
  const warnings = [...(changes?.warnings ?? []), ...extraWarnings];
  if (removed.length) result.removed = removed;
  if (warnings.length) result.warnings = warnings;
  return { content: [{ type: 'text' as const, text: `${message} (version ${board.version})\n${JSON.stringify(result)}` }], structuredContent: result };
}

/** Turns expected failures (bad id, unknown card…) into tool errors the model can read and fix. */
async function guard<R extends CallToolResult>(run: () => Promise<R>): Promise<R | (CallToolResult & { isError: true })> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof BoardError) return { content: [{ type: 'text', text: error.message }], isError: true };
    throw error;
  }
}

/** The board without card contents: enough to plan edits at a fraction of the size. */
function summarize(board: BoardT) {
  return {
    id: board.id,
    url: boardUrl(board.id),
    title: board.title,
    ...(board.subtitle !== undefined && { subtitle: board.subtitle }),
    columns: board.columns,
    version: board.version,
    updatedAt: board.updatedAt,
    sections: board.sections.map((s) => ({ id: s.id, title: s.title })),
    cards: board.cards.map((c) => ({
      id: c.id,
      type: c.content.type,
      title: c.title,
      ...(c.tone && { tone: c.tone }),
      ...(c.section && { section: c.section }),
      updatedAt: c.updatedAt,
    })),
  };
}

// Reads and additive writes default to "main"; destructive tools require the id, so a forgotten
// parameter can never clear the user's main board.
const boardParam = Id.default('main').describe('Board id (one JSON file per board). Default "main".');
const targetBoard = Id.describe('Board id (required: this tool can remove data).');
const expectedVersion = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe('Write only if the board is still at this version (from a previous result or board_get); 0 means it must not exist yet. On mismatch nothing is written.');
const settingsShape = {
  ...BoardSettings.partial().shape,
  subtitle: BoardSettings.shape.subtitle.unwrap().nullable().optional().describe('null removes the subtitle.'),
};
const PatchOp = z.strictObject({ card: Id.describe('Id of the card to update.'), ...cardPatchShape });

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const DESTRUCTIVE = { ...WRITE, destructiveHint: true } as const;
// append/prepend ops add again on a retry, and null removes fields: neither idempotent nor additive.
const PATCH = { ...DESTRUCTIVE, idempotentHint: false } as const;
const READ = { readOnlyHint: true, openWorldHint: false } as const;

const PATCH_HELP =
  'null removes an optional field (subtitle, tone, section, source...) or a content key. Content arrays given in "content" are replaced; ' +
  `to edit them in place use "ops": [{"op": "append"|"prepend"|"upsert"|"remove", "path": "<array field>", "values": [...], "key"?: "<field>", "keep"?: N}] ` +
  '(upsert needs key and replaces the element with the same key or appends it; remove drops elements equal to values, or whose key is in values; keep trims after append/prepend). ' +
  'Unknown fields are rejected. The card type cannot change.';

export async function createBoardServer(): Promise<McpServer> {
  const server = new McpServer({ name: 'board-ai', title: 'Board AI', version: pkg.version }, { instructions: INSTRUCTIONS });
  (await getSkills()).attach(server);

  server.registerTool(
    'board_list',
    {
      title: 'List boards',
      description: 'List the local boards with their URL, title and number of cards.',
      inputSchema: z.strictObject({}),
      annotations: READ,
    },
    async () => {
      const boards = await listBoards();
      return ok(
        boards.length ? `${boards.length} board(s).` : 'No board yet. Create one with board_apply or board_configure.',
        boards.map((b) => ({ ...b, url: boardUrl(b.id) })),
      );
    },
  );

  server.registerTool(
    'board_get',
    {
      title: 'Read a board',
      description:
        'Read a board. Default mode "summary": settings, version and per card its id, type, title, tone, section and updatedAt, without content. ' +
        'Add "cards" to get the full content of some cards, or mode "full" for the whole JSON. Read it before editing a board you did not build in this session.',
      inputSchema: z.strictObject({
        board: boardParam,
        mode: z.enum(['summary', 'full']).default('summary'),
        cards: z.array(Id).min(1).max(50).optional().describe('Ids of cards whose full content to include.'),
      }),
      annotations: READ,
    },
    async ({ board, mode, cards }) =>
      guard(async () => {
        const state = await getBoard(board);
        if (!state) return ok(`Board "${board}" does not exist yet (version 0).`);
        if (mode === 'full') return ok(`Board "${board}" (version ${state.version}):`, state);
        const data: Record<string, unknown> = summarize(state);
        if (cards) {
          data.details = state.cards.filter((c) => cards.includes(c.id));
          const missing = cards.filter((id) => !state.cards.some((c) => c.id === id));
          if (missing.length) data.missing = missing;
        }
        return ok(`Board "${board}" (version ${state.version}, ${state.cards.length} card(s)):`, data);
      }),
  );

  server.registerTool(
    'board_configure',
    {
      title: 'Create or configure a board',
      description:
        'Create a board if missing, or update its title, subtitle, grid columns and sections. ' +
        '"sections" REPLACES the whole ordered list: omitted sections are deleted and their cards move to the top group. Open the returned URL to show the board.',
      inputSchema: z.strictObject({ board: boardParam, ...settingsShape, expectedVersion }),
      outputSchema: WriteResult,
      // "sections" replaces the list and drops the omitted ones.
      annotations: DESTRUCTIVE,
    },
    async ({ board, expectedVersion: version, ...config }) =>
      guard(async () => written(`Board "${board}" saved. Open ${boardUrl(board)}`, await configureBoard(board, config, { expectedVersion: version }))),
  );

  server.registerTool(
    'board_apply',
    {
      title: 'Build or update a whole board',
      description:
        'Settings (title, subtitle, columns, sections) and cards in ONE atomic call; the preferred way to build a board. ' +
        'Cards are added or replaced by id and placed first, in the order listed; cards not listed stay after them. ' +
        'prune (opt-in, default false) REMOVES every card not listed, making the board exactly this list. ' +
        `"sections" replaces the whole list when given. Content types: ${CARD_TYPES.join(', ')}; see the board-display skill.`,
      inputSchema: z.strictObject({
        board: targetBoard,
        ...settingsShape,
        cards: z.array(CardInput).max(200),
        prune: z.boolean().default(false).describe('Remove the cards that are not listed. Default false.'),
        expectedVersion,
      }),
      outputSchema: WriteResult,
      annotations: DESTRUCTIVE,
    },
    async ({ board, expectedVersion: version, ...input }) =>
      guard(async () => written(`Board "${board}" applied. Open ${boardUrl(board)}`, await applyBoard(board, input, { expectedVersion: version }))),
  );

  server.registerTool(
    'board_put_cards',
    {
      title: 'Add or replace cards',
      description:
        'Add cards, or overwrite cards that have the same id (in place, keeping their position). Creates the board if missing. ' +
        `Send several cards in one call. Content types: ${CARD_TYPES.join(', ')}; ` +
        'see the board-display skill for each schema and layout advice.',
      inputSchema: z.strictObject({
        board: boardParam,
        cards: z.array(CardInput).min(1).max(50),
        expectedVersion,
      }),
      outputSchema: WriteResult,
      // Overwrites cards with the same id; sending the same cards twice gives the same board.
      annotations: DESTRUCTIVE,
    },
    async ({ board, cards, expectedVersion: version }) =>
      guard(async () => written(`${cards.length} card(s) saved on "${board}".`, await putCards(board, cards, { expectedVersion: version }))),
  );

  server.registerTool(
    'board_patch_card',
    {
      title: 'Update part of a card',
      description:
        'Change some fields of one card without resending it: envelope fields (title, subtitle, tone, span, size, section, source...), ' +
        'a shallow merge into its content (e.g. {"content": {"value": 42}} on a kpi) and/or array ops. ' +
        PATCH_HELP +
        ' Use board_patch_cards to update several cards at once.',
      inputSchema: z.strictObject({ board: boardParam, ...PatchOp.shape, expectedVersion }),
      outputSchema: WriteResult,
      annotations: PATCH,
    },
    async ({ board, expectedVersion: version, ...patch }) =>
      guard(async () =>
        written(`Card "${String(patch.card)}" updated on "${board}".`, await patchCards(board, [patch as CardPatchOp], { expectedVersion: version })),
      ),
  );

  server.registerTool(
    'board_patch_cards',
    {
      title: 'Update several cards',
      description:
        'Apply partial updates to several cards in one atomic write (live dashboards: new values, appended log lines, upserted rows). ' +
        'Each patch names its card and takes the same fields as board_patch_card. ' +
        PATCH_HELP +
        ' If one patch is invalid nothing is written.',
      inputSchema: z.strictObject({ board: boardParam, patches: z.array(PatchOp).min(1).max(50), expectedVersion }),
      outputSchema: WriteResult,
      annotations: PATCH,
    },
    async ({ board, patches, expectedVersion: version }) =>
      guard(async () =>
        written(`${patches.length} card patch(es) applied on "${board}".`, await patchCards(board, patches as CardPatchOp[], { expectedVersion: version })),
      ),
  );

  server.registerTool(
    'board_move_cards',
    {
      title: 'Reorder cards',
      description: 'Put the listed cards first, in this order; cards not listed keep their relative order after them. Sections still group cards by their section.',
      inputSchema: z.strictObject({ board: boardParam, order: z.array(Id).min(1), expectedVersion }),
      outputSchema: WriteResult,
      annotations: WRITE,
    },
    async ({ board, order, expectedVersion: version }) =>
      guard(async () => written(`Cards reordered on "${board}".`, await moveCards(board, order, { expectedVersion: version }))),
  );

  server.registerTool(
    'board_remove_cards',
    {
      title: 'Remove cards',
      description: 'Remove cards by id from a board.',
      inputSchema: z.strictObject({ board: targetBoard, cards: z.array(Id).min(1), expectedVersion }),
      outputSchema: WriteResult,
      annotations: DESTRUCTIVE,
    },
    async ({ board, cards, expectedVersion: version }) =>
      guard(async () => {
        const { board: state, removed, missing } = await removeCards(board, cards, { expectedVersion: version });
        return written(`Removed ${removed.length} card(s) from "${board}".`, state, missing.length ? [`Not found: ${missing.join(', ')}.`] : []);
      }),
  );

  server.registerTool(
    'board_clear',
    {
      title: 'Clear a board',
      description: 'Remove every card of a board (and its sections unless keepSections is true). The board itself and its title stay.',
      inputSchema: z.strictObject({ board: targetBoard, keepSections: z.boolean().default(true), expectedVersion }),
      outputSchema: WriteResult,
      annotations: DESTRUCTIVE,
    },
    async ({ board, keepSections, expectedVersion: version }) =>
      guard(async () => written(`Board "${board}" cleared.`, await clearBoard(board, keepSections, { expectedVersion: version }))),
  );

  server.registerTool(
    'board_delete',
    {
      title: 'Delete a board',
      description:
        'Delete a board and its JSON file. Its last version stays in board_history and can be restored, unless purge is true: ' +
        'then every saved version is erased too (use it to get rid of content that must not be kept, such as a pasted secret). ' +
        'Ask the user before deleting a board you did not create.',
      inputSchema: z.strictObject({
        board: Id,
        purge: z.boolean().default(false).describe('Also erase every saved version of the board, so nothing can be restored. Default false.'),
      }),
      outputSchema: z.object({ board: z.string(), deleted: z.boolean(), purged: z.boolean() }),
      annotations: DESTRUCTIVE,
    },
    async ({ board, purge }) =>
      guard(async () => {
        const result = { board, deleted: await deleteBoard(board, { purge }), purged: purge };
        const message = `${result.deleted ? `Board "${board}" deleted.` : `Board "${board}" did not exist.`}${purge ? ' Its history was erased.' : ''}`;
        return { content: [{ type: 'text' as const, text: message }], structuredContent: result };
      }),
  );

  server.registerTool(
    'board_history',
    {
      title: 'List saved versions',
      description:
        `List the saved versions of a board, newest first: ${HISTORY_LIMIT} are kept, each write, hand edit and delete saving the version it replaces ` +
        '(automatic source refreshes and writes that change nothing save none). Returns the latest 20 unless you pass "limit". Restore one with board_restore.',
      inputSchema: z.strictObject({
        board: boardParam,
        limit: z.number().int().min(1).max(HISTORY_LIMIT).default(20).describe(`How many versions to list, newest first (1 to ${HISTORY_LIMIT}). Default 20.`),
      }),
      outputSchema: z.object({
        board: z.string(),
        versions: z.array(
          z.object({ version: z.number().int(), savedAt: z.string(), reason: z.enum(['write', 'delete']), title: z.string(), cardCount: z.number().int() }),
        ),
      }),
      annotations: READ,
    },
    async ({ board, limit }) =>
      guard(async () => {
        const result = { board, versions: await boardHistory(board, limit) };
        const message = result.versions.length ? `${result.versions.length} saved version(s) of "${board}".` : `No saved version of "${board}".`;
        return { content: [{ type: 'text' as const, text: `${message}\n${JSON.stringify(result)}` }], structuredContent: result };
      }),
  );

  server.registerTool(
    'board_restore',
    {
      title: 'Restore a saved version',
      description:
        'Put a saved version of a board back (see board_history), also for a deleted board. It becomes a new version; the state it replaces is saved, so a restore can be undone.',
      inputSchema: z.strictObject({ board: targetBoard, version: z.number().int().min(0), expectedVersion }),
      outputSchema: WriteResult,
      annotations: { ...DESTRUCTIVE, idempotentHint: false },
    },
    async ({ board, version, expectedVersion: current }) =>
      guard(async () => written(`Version ${version} of "${board}" restored.`, await restoreBoard(board, version, { expectedVersion: current }))),
  );

  server.registerResource(
    'board',
    new ResourceTemplate('board://{id}', {
      list: async () => ({
        resources: (await listBoards()).map((b) => ({ uri: `board://${b.id}`, name: b.id, title: b.title, mimeType: 'application/json' })),
      }),
    }),
    { title: 'Board state', description: 'Full JSON state of a local board.', mimeType: 'application/json' },
    async (uri, { id }) => {
      // Not-found has its own error code, so clients can tell a missing board from a server failure.
      const board = Id.safeParse(id).success ? await getBoard(String(id)) : null;
      if (!board) throw new ResourceNotFoundError(uri.href);
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(board, null, 2) }] };
    },
  );

  return server;
}
