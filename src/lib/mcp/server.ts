import 'server-only';
import path from 'node:path';
import { McpServer, ResourceTemplate, type CallToolResult } from '@modelcontextprotocol/server';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import * as z from 'zod';
import { CardInput, Id, SectionDef, Tone, type BoardT } from '@/lib/board/schema';
import {
  BoardError,
  clearBoard,
  configureBoard,
  deleteBoard,
  getBoard,
  listBoards,
  moveCards,
  patchCard,
  putCards,
  removeCards,
} from '@/lib/board/store';

export const BOARD_URL = (process.env.BOARD_PUBLIC_URL ?? 'http://127.0.0.1:3333').replace(/\/$/, '');
export const SKILLS_DIR = path.join(process.cwd(), 'skills');

const INSTRUCTIONS = `board-ai drives a local information board shown in the user's browser at ${BOARD_URL}.
Before building a board, load the "board-display" skill (skill://board-display/SKILL.md): it explains the card types, layout rules and local data recipes.
Typical flow: board_configure (title, sections) → board_put_cards (batch) → board_patch_card for live updates. Every change appears instantly in the browser.`;

type SkillCatalog = Awaited<ReturnType<typeof loadSkills>>;
const g = globalThis as typeof globalThis & { __boardSkills?: Promise<SkillCatalog> };

/** The skills catalog is scanned once per process (and kept across dev hot reloads). */
export function getSkills(): Promise<SkillCatalog> {
  g.__boardSkills ??= loadSkills(SKILLS_DIR, {
    onWarning: ({ path: p, message }) => console.error(`[board] skill ${p}: ${message}`),
  });
  return g.__boardSkills;
}

const boardUrl = (id: string) => `${BOARD_URL}/b/${id}`;

function summary(board: BoardT) {
  return {
    id: board.id,
    url: boardUrl(board.id),
    title: board.title,
    version: board.version,
    sections: board.sections.map((s) => s.id),
    cards: board.cards.map((c) => ({ id: c.id, type: c.content.type, section: c.section ?? null })),
  };
}

function ok(message: string, data?: unknown): CallToolResult {
  const text = data === undefined ? message : `${message}\n${JSON.stringify(data, null, 2)}`;
  return { content: [{ type: 'text', text }] };
}

/** Turns expected failures (bad id, unknown card…) into tool errors the model can read and fix. */
async function guard(run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof BoardError) return { content: [{ type: 'text', text: error.message }], isError: true };
    throw error;
  }
}

const boardParam = Id.default('main').describe('Board id (one JSON file per board). Default "main".');

export async function createBoardServer(): Promise<McpServer> {
  const server = new McpServer({ name: 'board-ai', title: 'Board AI', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  (await getSkills()).attach(server);

  server.registerTool(
    'board_list',
    {
      title: 'List boards',
      description: 'List the local boards with their URL, title and number of cards.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const boards = await listBoards();
      return ok(
        boards.length ? `${boards.length} board(s).` : 'No board yet. Create one with board_configure.',
        boards.map((b) => ({ ...b, url: boardUrl(b.id) })),
      );
    },
  );

  server.registerTool(
    'board_get',
    {
      title: 'Read a board',
      description: 'Return the full JSON state of a board (sections and every card with its content). Read it before editing a board you did not build in this session.',
      inputSchema: z.object({ board: boardParam }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ board }) =>
      guard(async () => {
        const state = await getBoard(board);
        if (!state) return ok(`Board "${board}" does not exist yet.`);
        return ok(`Board "${board}" (${boardUrl(board)}):`, state);
      }),
  );

  server.registerTool(
    'board_configure',
    {
      title: 'Create or configure a board',
      description:
        'Create a board if missing, or update its title, subtitle, grid columns and sections. ' +
        '"sections" replaces the whole ordered list of sections (cards of a removed section move to the top group). Open the returned URL to show the board.',
      inputSchema: z.object({
        board: boardParam,
        title: z.string().min(1).max(120).optional(),
        subtitle: z.string().max(300).nullable().optional().describe('null removes the subtitle.'),
        columns: z.number().int().min(1).max(12).optional().describe('Grid columns, default 12. Card spans are relative to this.'),
        sections: z.array(SectionDef).max(30).optional().describe('Ordered sections (groups of cards with a heading).'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ board, ...config }) =>
      guard(async () => {
        const state = await configureBoard(board, config);
        return ok(`Board "${board}" saved. Open ${boardUrl(board)}`, summary(state));
      }),
  );

  server.registerTool(
    'board_put_cards',
    {
      title: 'Add or replace cards',
      description:
        'Add cards, or replace cards that have the same id (in place, keeping their position). Creates the board if missing. ' +
        'Send several cards in one call. Content types: kpi, markdown, table, list, status, progress, chart, metadata, code, alert, timeline; ' +
        'see the board-display skill for each schema and layout advice.',
      inputSchema: z.object({
        board: boardParam,
        cards: z.array(CardInput).min(1).max(50),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ board, cards }) =>
      guard(async () => {
        const state = await putCards(board, cards);
        return ok(`${cards.length} card(s) saved on "${board}" (${boardUrl(board)}).`, summary(state));
      }),
  );

  server.registerTool(
    'board_patch_card',
    {
      title: 'Update part of a card',
      description:
        'Change some fields of one card without resending it: title, subtitle, tone, span, size, section, source, and/or a shallow merge into its content ' +
        '(e.g. {"content": {"value": 42, "delta": {...}}} on a kpi). Content arrays (rows, items, data) are replaced, not merged. The card type cannot change.',
      inputSchema: z.object({
        board: boardParam,
        card: Id.describe('Id of the card to update.'),
        title: z.string().min(1).max(120).optional(),
        subtitle: z.string().max(200).optional(),
        section: Id.optional(),
        span: z.number().int().min(1).max(12).optional(),
        size: z.enum(['sm', 'md', 'lg']).optional(),
        tone: Tone.optional(),
        source: z.string().max(200).optional(),
        content: z.record(z.string(), z.unknown()).optional().describe('Fields merged into the card content (same schema as its type).'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ board, card, ...patch }) =>
      guard(async () => {
        await patchCard(board, card, patch);
        return ok(`Card "${card}" updated on "${board}".`);
      }),
  );

  server.registerTool(
    'board_move_cards',
    {
      title: 'Reorder cards',
      description: 'Put the listed cards first, in this order; cards not listed keep their relative order after them. Sections still group cards by their section.',
      inputSchema: z.object({ board: boardParam, order: z.array(Id).min(1) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ board, order }) =>
      guard(async () => {
        const state = await moveCards(board, order);
        return ok(`Cards reordered on "${board}".`, summary(state).cards.map((c) => c.id));
      }),
  );

  server.registerTool(
    'board_remove_cards',
    {
      title: 'Remove cards',
      description: 'Remove cards by id from a board.',
      inputSchema: z.object({ board: boardParam, cards: z.array(Id).min(1) }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ board, cards }) =>
      guard(async () => {
        const { removed, missing } = await removeCards(board, cards);
        return ok(`Removed ${removed.length} card(s) from "${board}".${missing.length ? ` Not found: ${missing.join(', ')}.` : ''}`);
      }),
  );

  server.registerTool(
    'board_clear',
    {
      title: 'Clear a board',
      description: 'Remove every card of a board (and its sections unless keepSections is true). The board itself and its title stay.',
      inputSchema: z.object({ board: boardParam, keepSections: z.boolean().default(true) }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ board, keepSections }) =>
      guard(async () => {
        await clearBoard(board, keepSections);
        return ok(`Board "${board}" cleared.`);
      }),
  );

  server.registerTool(
    'board_delete',
    {
      title: 'Delete a board',
      description: 'Delete a board and its JSON file. Ask the user before deleting a board you did not create.',
      inputSchema: z.object({ board: Id }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ board }) =>
      guard(async () => ok((await deleteBoard(board)) ? `Board "${board}" deleted.` : `Board "${board}" did not exist.`)),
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
      const board = await getBoard(String(id));
      if (!board) throw new Error(`Board "${String(id)}" does not exist.`);
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(board, null, 2) }] };
    },
  );

  return server;
}
