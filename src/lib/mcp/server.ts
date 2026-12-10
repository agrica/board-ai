import 'server-only';
import path from 'node:path';
import { McpServer, ResourceNotFoundError, ResourceTemplate, type CallToolResult, type ServerContext } from '@modelcontextprotocol/server';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import * as z from 'zod';
import pkg from '../../../package.json' with { type: 'json' };
import { cardPatchShape } from '@/lib/board/card-patch';
import { changesSince } from '@/lib/board/changes';
import { toMarkdown } from '@/lib/board/export';
import { logLinesByItem } from '@/lib/board/acks';
import { listFeedback } from '@/lib/board/feedback';
import { BoardSettings, CARD_TYPES, CardInput, Id, ID_PATTERN, type BoardT, type CardT, type FeedbackT } from '@/lib/board/schema';
import {
  AGENT_STATES,
  AGENTS_JOURNAL_KEEP,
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
  prunedCards,
  putCards,
  removeCards,
  reportAgent,
  restoreBoard,
  subscribe,
  VersionConflictError,
  type CardPatchOp,
  type WriteOptions,
} from '@/lib/board/store';
import { HISTORY_LIMIT } from '@/lib/board/history';
import { BOARD_URL, boardUrl } from '@/lib/board/url';
import { currentWorkspace } from '@/lib/board/workspace';
import { issues } from '@/lib/zod-issues';
import { confirmDestructive, verifyRequestState, type Confirmation } from './confirm';
import { lean } from './lean-schema';
import { registerPrompts } from './prompts';

export { BOARD_URL };
export const SKILLS_DIR = path.join(process.cwd(), 'skills');

/** Every tool createBoardServer registers (a test checks the list), named in the instructions for deferred tool search. */
export const BOARD_TOOLS = [
  'board_list',
  'board_get',
  'board_changes',
  'board_snapshot',
  'board_configure',
  'board_apply',
  'board_put_cards',
  'board_patch_cards',
  'board_move_cards',
  'board_remove_cards',
  'board_clear',
  'board_delete',
  'board_history',
  'board_restore',
  'board_report',
  'board_feedback',
  'board_await_answer',
] as const;
type BoardTool = (typeof BOARD_TOOLS)[number];

export const INSTRUCTIONS = `board-ai drives a local information board shown in the user's browser at ${BOARD_URL}.
Before building a board, load the "board-display" skill (skill://board-display/SKILL.md): it explains the card types, layout rules and local data recipes.
Typical flow: board_apply (title, sections and every card in one call) → board_patch_cards for live updates (field changes, or ops that append/upsert/remove rows, items, lines...). Every change appears instantly in the browser.
Write results are compact (version, changed card ids); board_get returns a summary unless you ask for mode "full" or for some cards; board_changes tells what changed since a version you saw. Pass expectedVersion (whole board) or ifUnchangedSince (per card) to refuse writing over changes you have not seen, and "as" with your agent id on shared boards. Every write keeps the previous version: board_history lists them, board_restore puts one back.
Long tasks: board_report posts your progress to the "agents" section. Ask the user with a prompt card and wait with board_await_answer; board_feedback lists what the user acknowledged.
Ids (boards, cards, sections, owners) match ${ID_PATTERN.source}. Destructive calls (prune, board_remove_cards, board_clear, board_delete) may answer that a confirmation is needed: ask the user, then call again with "confirm": true only if they agree.
If your client defers tool schemas (Claude Code tool search), load every board tool in one lookup: select:${BOARD_TOOLS.map((name) => `mcp__board__${name}`).join(',')}`;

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

/** One short line for the model, then the data as compact JSON: results stay cheap to read. */
function ok(message: string, data?: unknown): CallToolResult {
  return { content: [{ type: 'text', text: data === undefined ? message : `${message}\n${JSON.stringify(data)}` }] };
}

const fail = (message: string): CallToolResult & { isError: true } => ({ content: [{ type: 'text', text: message }], isError: true });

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
async function guard<R>(run: () => Promise<R>): Promise<R | (CallToolResult & { isError: true })> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof BoardError) return fail(error.message);
    throw error;
  }
}

/** The board without card contents: enough to plan edits at a fraction of the size. */
function summarize(board: BoardT, cards: CardT[] = board.cards) {
  return {
    id: board.id,
    url: boardUrl(board.id),
    title: board.title,
    ...(board.subtitle !== undefined && { subtitle: board.subtitle }),
    columns: board.columns,
    version: board.version,
    updatedAt: board.updatedAt,
    sections: board.sections.map((s) => ({ id: s.id, title: s.title })),
    ...(board.present && { present: board.present }),
    cards: cards.map((c) => ({
      id: c.id,
      type: c.content.type,
      title: c.title,
      ...(c.tone && { tone: c.tone }),
      ...(c.section && { section: c.section }),
      ...(c.owner && { owner: c.owner }),
      ...(c.group && { group: c.group }),
      updatedAt: c.updatedAt,
    })),
  };
}

type LogLineT = Extract<CardT['content'], { type: 'log' }>['lines'][number];
type LiveAck = FeedbackT & { line?: LogLineT; stale?: true };

/**
 * Acks of cards still on the board (the store forgets the acks a change makes stale; this also
 * covers a race with the page). A log line ack names its line by a hash, which tells a model
 * nothing: it gets the line itself, or stale when the line has left the log.
 */
function liveFeedback(board: BoardT | null, list: FeedbackT[]): LiveAck[] {
  const cards = new Map(board?.cards.map((c) => [c.id, c]));
  return list.flatMap((ack): LiveAck[] => {
    const card = cards.get(ack.card);
    if (!card) return [];
    if (card.content.type !== 'log' || ack.item === undefined) return [ack];
    const line = logLinesByItem(card).get(ack.item);
    return [line ? { ...ack, line } : { ...ack, stale: true }];
  });
}

// Reads and additive writes default to "main"; destructive tools require the id, so a forgotten
// parameter can never clear the user's main board.
const boardParam = Id.default('main').describe('Board id. Default "main".');
const targetBoard = Id.describe('Board id (required here).');
const expectedVersion = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe('Write only if the board is still at this version (0: must not exist yet); else nothing is written.');
const isoTime = z.iso.datetime({ offset: true });
const ifUnchangedSince = isoTime
  .optional()
  .describe("Write only if this card's updatedAt is not newer than this; other cards' changes do not conflict.");
const ownerShape = {
  as: Id.optional().describe("Your agent id on a shared board: new cards become yours, other owners' cards are refused (prune spares them)."),
  force: z.boolean().optional().describe('With "as": override the owner check. Only when the user asked you to take over.'),
};
/** Consent for destructive calls from clients that cannot ask the user themselves (see confirm.ts). */
const confirmParam = z.boolean().optional().describe('true only after the user approved this destruction in the conversation.');
const settingsShape = {
  ...BoardSettings.partial().shape,
  subtitle: BoardSettings.shape.subtitle.unwrap().nullable().optional().describe('null removes the subtitle.'),
  present: BoardSettings.shape.present.unwrap().nullable().optional().describe('Presentation mode: open pages show this section full screen ({section, follow}). null ends it.'),
};
const PatchOp = z.strictObject({ card: Id.describe('Id of the card to update.'), ...cardPatchShape, ifUnchangedSince });
const PutCard = CardInput.extend({ ifUnchangedSince });

/**
 * Cards as the tools declare them: the envelope in full, the content only by its type. The full
 * content schema (every type with its descriptions) is about 27 KB of JSON Schema; inlined in
 * board_apply and board_put_cards it made tools/list about 88 KB, which every session pays before
 * its first call. The board-display skill documents each type, and the handlers validate with the
 * strict schema (cardsOf), whose messages name the bad field.
 */
const CardArg = CardInput.extend({
  content: z
    .looseObject({ type: z.enum(CARD_TYPES as [CardT['content']['type'], ...CardT['content']['type'][]]) })
    .describe('The card content: "type" picks its fields, documented in skill://board-display/card-types.md.'),
});
const PutCardArg = CardArg.extend({ ifUnchangedSince });

/** Checks tool cards against the strict card schema; the thrown message names the card and the field. */
function cardsOf<S extends z.ZodType>(schema: S, cards: unknown[]): z.infer<S>[] {
  return cards.map((card, i) => {
    const parsed = schema.safeParse(card);
    if (parsed.success) return parsed.data;
    const id = (card as { id?: unknown }).id;
    throw new BoardError(`cards[${i}]${typeof id === 'string' ? ` ("${id}")` : ''}: ${issues(parsed.error)}`);
  });
}

/** Prompt answers are only taken on the default workspace's pages: workspace pages are read-only. */
const WORKSPACE_PROMPT =
  'Prompt cards cannot be answered in a workspace: its pages are read-only. Ask the user in the conversation, or use a board of the default workspace (/api/mcp).';

/** A warning for writes that put prompt cards on a workspace board, where nobody can answer them. */
function promptWarnings(board: BoardT): string[] {
  if (!currentWorkspace()) return [];
  const changed = new Set((changesOf(board)?.patch.upsert ?? []).map((c) => c.id));
  const prompts = board.cards.filter((c) => c.content.type === 'prompt' && changed.has(c.id)).map((c) => c.id);
  return prompts.length ? [`${prompts.join(', ')}: ${WORKSPACE_PROMPT}`] : [];
}
type PatchOpT = z.infer<typeof PatchOp>;

/** Splits the per-card ifUnchangedSince off the cards or patches, into the store's map. */
function unchangedMap<T extends { ifUnchangedSince?: string }>(items: T[], idOf: (item: T) => string) {
  const since: Record<string, string> = {};
  const rest = items.map(({ ifUnchangedSince: at, ...item }) => {
    if (at !== undefined) since[idOf(item as T)] = at;
    return item;
  });
  return { rest, since: Object.keys(since).length ? since : undefined };
}

function patchWith(board: string, patches: PatchOpT[], version: number | undefined, as?: string, force?: boolean) {
  const { rest, since } = unchangedMap(patches, (p) => p.card);
  return patchCards(board, rest as CardPatchOp[], { expectedVersion: version, ifUnchangedSince: since, ...owner(as, force) });
}

const owner = (as?: string, force?: boolean): Pick<WriteOptions, 'as' | 'force'> => ({ ...(as !== undefined && { as }), ...(force && { force }) });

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

/** More cards than this in one board_remove_cards call asks the user first (when the client can ask). */
export const REMOVE_CONFIRM_ABOVE = 5;
export const AWAIT_MAX_SECONDS = 300;

/** The result of a destructive call the user declined: an error, so the model does not report it as done. */
const declined = (what: string) => fail(`The user declined: ${what}. Nothing was changed.`);

/**
 * Routes every tool schema through lean(): tools/list advertises slim JSON Schemas while the
 * handlers keep validating with the full zod schemas.
 */
function leanTools(server: McpServer) {
  const register = server.registerTool.bind(server) as (name: string, config: { inputSchema?: z.ZodType; outputSchema?: z.ZodType }, handler: unknown) => unknown;
  server.registerTool = ((name: string, config: { inputSchema?: z.ZodType; outputSchema?: z.ZodType }, handler: unknown) =>
    register(
      name,
      { ...config, ...(config.inputSchema && { inputSchema: lean(config.inputSchema) }), ...(config.outputSchema && { outputSchema: lean(config.outputSchema) }) },
      handler,
    )) as typeof server.registerTool;
}

export async function createBoardServer(): Promise<McpServer> {
  const server = new McpServer(
    { name: 'board-ai', title: 'Board AI', version: pkg.version },
    { instructions: INSTRUCTIONS, requestState: { verify: verifyRequestState } },
  );
  (await getSkills()).attach(server);
  registerPrompts(server, SKILLS_DIR);
  leanTools(server);

  /** Asks the user before a destructive change when the client supports it; resolves the expectedVersion to write with. */
  async function confirm(
    ctx: ServerContext,
    request: { tool: BoardTool; board: string; version: number; args: { confirm?: boolean }; message: string },
  ): Promise<Confirmation> {
    return confirmDestructive(server, ctx, { ...request, confirmed: request.args.confirm === true });
  }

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
        'Read a board. Default mode "summary": settings, version and per card its id, type, title, tone, section, owner and updatedAt, without content. ' +
        'Add "cards" to get the full content of some cards, or mode "full" for the whole JSON; "owner" keeps only the cards of one owner. Read it before editing a board you did not build in this session.',
      inputSchema: z.strictObject({
        board: boardParam,
        mode: z.enum(['summary', 'full']).default('summary'),
        cards: z.array(Id).min(1).max(50).optional().describe('Ids of cards whose full content to include.'),
        owner: Id.optional().describe('Only the cards maintained by this owner.'),
      }),
      annotations: READ,
    },
    async ({ board, mode, cards, owner: by }) =>
      guard(async () => {
        const state = await getBoard(board);
        if (!state) return ok(`Board "${board}" does not exist yet (version 0).`);
        const kept = by === undefined ? state.cards : state.cards.filter((c) => c.owner === by);
        if (mode === 'full') return ok(`Board "${board}" (version ${state.version}):`, by === undefined ? state : { ...state, cards: kept });
        const data: Record<string, unknown> = summarize(state, kept);
        if (cards) {
          data.details = kept.filter((c) => cards.includes(c.id));
          const missing = cards.filter((id) => !kept.some((c) => c.id === id));
          if (missing.length) data.missing = missing;
        }
        return ok(`Board "${board}" (version ${state.version}, ${kept.length} card(s)${by === undefined ? '' : ` owned by ${by}`}):`, data);
      }),
  );

  server.registerTool(
    'board_changes',
    {
      title: 'What changed since a version',
      description:
        'List what changed on a board since a version you saw (from a write result or board_get): settings, cards added, modified (with the fields that changed) and removed. ' +
        'Add "cards" to restrict it to some cards and get their current content. Cheaper than board_get when you come back to a board. ' +
        'Works while that version is in the history; otherwise the closest older kept version is used and the result says so.',
      inputSchema: z.strictObject({
        board: boardParam,
        since: z.number().int().min(0).describe('The version you last saw.'),
        cards: z.array(Id).min(1).max(50).optional().describe('Only these cards, with their current content when they changed.'),
      }),
      annotations: READ,
    },
    async ({ board, since, cards }) =>
      guard(async () => {
        const changes = await changesSince(board, since, cards);
        const count = changes.added.length + changes.modified.length + changes.removed.length;
        const head = changes.version === since ? `No change on "${board}" since version ${since}.` : `${count} card change(s) on "${board}" from version ${changes.base} to ${changes.version}.`;
        return ok(head, changes);
      }),
  );

  server.registerTool(
    'board_snapshot',
    {
      title: 'Board as Markdown',
      description:
        'Read a board as compact Markdown (tables, lists, callouts, $$ math, figure descriptions): to quote it, summarize it or reason over it without the JSON. ' +
        '"section" for one section, "onlyIssues" for the cards with warnings, errors or stale data.',
      inputSchema: z.strictObject({
        board: boardParam,
        section: Id.optional().describe('Only this section.'),
        onlyIssues: z.boolean().optional().describe('Only cards that need attention.'),
      }),
      annotations: READ,
    },
    async ({ board, section, onlyIssues }) =>
      guard(async () => {
        const state = await getBoard(board);
        if (!state) return fail(`Board "${board}" does not exist.`);
        if (section !== undefined && !state.sections.some((s) => s.id === section)) {
          return fail(`Unknown section "${section}" (sections: ${state.sections.map((s) => s.id).join(', ') || 'none'}).`);
        }
        return ok(toMarkdown(state, { section, onlyIssues, url: boardUrl(board), frontmatter: false }));
      }),
  );

  server.registerTool(
    'board_configure',
    {
      title: 'Create or configure a board',
      description:
        'Create a board if missing, or update its title, subtitle, grid columns, sections and presentation (present). ' +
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
        'prune (opt-in, default false) REMOVES every card not listed (with "as": only your own), making the board exactly this list; the user may be asked to confirm. ' +
        `"sections" replaces the whole list when given. Content types: ${CARD_TYPES.join(', ')}; see the board-display skill.`,
      inputSchema: z.strictObject({
        board: targetBoard,
        ...settingsShape,
        cards: z.array(CardArg).max(200),
        prune: z.boolean().default(false).describe('Remove the cards that are not listed. Default false.'),
        expectedVersion,
        ...ownerShape,
        confirm: confirmParam,
      }),
      outputSchema: WriteResult,
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) =>
      guard(async () => {
        const { board, expectedVersion: version, as, force, confirm: _consent, ...rest } = args;
        const input = { ...rest, cards: cardsOf(CardInput, rest.cards) };
        let expected = version;
        if (input.prune) {
          const current = await getBoard(board);
          const victims = prunedCards(current, input.cards.map((c) => c.id), { as, force });
          if (current && victims.length) {
            const answer = await confirm(ctx, {
              tool: 'board_apply',
              board,
              version: current.version,
              args,
              message: `Remove ${victims.length} card(s) from the board "${current.title}" (${victims.slice(0, 10).join(', ')}${victims.length > 10 ? '…' : ''})?`,
            });
            if (answer.status === 'ask' || answer.status === 'refused') return answer.result;
            if (answer.status === 'declined') return declined(`pruning ${victims.length} card(s) from "${board}"`);
            if (answer.status === 'confirmed') expected ??= answer.version;
          }
        }
        const state = await applyBoard(board, input, { expectedVersion: expected, ...owner(as, force) });
        return written(`Board "${board}" applied. Open ${boardUrl(board)}`, state, promptWarnings(state));
      }),
  );

  server.registerTool(
    'board_put_cards',
    {
      title: 'Add or replace cards',
      description:
        'Add cards, or overwrite cards that have the same id (in place, keeping their position). Creates the board if missing. ' +
        `Send several cards in one call. Content types: ${CARD_TYPES.join(', ')}; ` +
        'see the board-display skill for each schema and layout advice. A card may carry ifUnchangedSince (not stored) to refuse overwriting a newer version of it.',
      inputSchema: z.strictObject({
        board: boardParam,
        cards: z.array(PutCardArg).min(1).max(50),
        expectedVersion,
        ...ownerShape,
      }),
      outputSchema: WriteResult,
      // Overwrites cards with the same id; sending the same cards twice gives the same board.
      annotations: DESTRUCTIVE,
    },
    async ({ board, cards, expectedVersion: version, as, force }) =>
      guard(async () => {
        const { rest, since } = unchangedMap(cardsOf(PutCard, cards), (c) => c.id);
        const state = await putCards(board, rest, { expectedVersion: version, ifUnchangedSince: since, ...owner(as, force) });
        return written(`${cards.length} card(s) saved on "${board}".`, state, promptWarnings(state));
      }),
  );

  server.registerTool(
    'board_patch_cards',
    {
      title: 'Update several cards',
      description:
        'Apply partial updates to several cards in one atomic write (live dashboards: new values, appended log lines, upserted rows). ' +
        'Each patch names its card and changes some of its fields without resending it: envelope fields (title, subtitle, tone, span, size, section, source...), ' +
        'a shallow merge into its content (e.g. {"content": {"value": 42}} on a kpi) and/or array ops; ifUnchangedSince guards that card. One patch updates one card. ' +
        PATCH_HELP +
        ' If one patch is invalid nothing is written.',
      inputSchema: z.strictObject({ board: boardParam, patches: z.array(PatchOp).min(1).max(50), expectedVersion, ...ownerShape }),
      outputSchema: WriteResult,
      annotations: PATCH,
    },
    async ({ board, patches, expectedVersion: version, as, force }) =>
      guard(async () => written(`${patches.length} card patch(es) applied on "${board}".`, await patchWith(board, patches, version, as, force))),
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
      description: `Remove cards by id from a board. Removing more than ${REMOVE_CONFIRM_ABOVE} cards may ask the user to confirm.`,
      inputSchema: z.strictObject({ board: targetBoard, cards: z.array(Id).min(1), expectedVersion, ...ownerShape, confirm: confirmParam }),
      outputSchema: WriteResult,
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) =>
      guard(async () => {
        const { board, cards, expectedVersion: version, as, force } = args;
        let expected = version;
        const current = await getBoard(board);
        const present = current?.cards.filter((c) => cards.includes(c.id)) ?? [];
        if (current && present.length > REMOVE_CONFIRM_ABOVE) {
          const answer = await confirm(ctx, {
            tool: 'board_remove_cards',
            board,
            version: current.version,
            args,
            message: `Remove ${present.length} cards from the board "${current.title}"?`,
          });
          if (answer.status === 'ask' || answer.status === 'refused') return answer.result;
          if (answer.status === 'declined') return declined(`removing ${present.length} card(s) from "${board}"`);
          if (answer.status === 'confirmed') expected ??= answer.version;
        }
        const { board: state, removed, missing } = await removeCards(board, cards, { expectedVersion: expected, ...owner(as, force) });
        return written(`Removed ${removed.length} card(s) from "${board}".`, state, missing.length ? [`Not found: ${missing.join(', ')}.`] : []);
      }),
  );

  server.registerTool(
    'board_clear',
    {
      title: 'Clear a board',
      description: 'Remove every card of a board (and its sections unless keepSections is true). The board itself and its title stay. The user may be asked to confirm.',
      inputSchema: z.strictObject({ board: targetBoard, keepSections: z.boolean().default(true), expectedVersion, ...ownerShape, confirm: confirmParam }),
      outputSchema: WriteResult,
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) =>
      guard(async () => {
        const { board, keepSections, expectedVersion: version, as, force } = args;
        let expected = version;
        const current = await getBoard(board);
        if (current?.cards.length) {
          const answer = await confirm(ctx, {
            tool: 'board_clear',
            board,
            version: current.version,
            args,
            message: `Remove all ${current.cards.length} card(s) of the board "${current.title}"?`,
          });
          if (answer.status === 'ask' || answer.status === 'refused') return answer.result;
          if (answer.status === 'declined') return declined(`clearing "${board}"`);
          if (answer.status === 'confirmed') expected ??= answer.version;
        }
        return written(`Board "${board}" cleared.`, await clearBoard(board, keepSections, { expectedVersion: expected, ...owner(as, force) }));
      }),
  );

  server.registerTool(
    'board_delete',
    {
      title: 'Delete a board',
      description:
        'Delete a board and its JSON file. Its last version stays in board_history and can be restored, unless purge is true: ' +
        'then every saved version is erased too (use it to get rid of content that must not be kept, such as a pasted secret). ' +
        'Ask the user before deleting a board you did not create; the user may also be asked to confirm.',
      inputSchema: z.strictObject({
        board: Id,
        purge: z.boolean().default(false).describe('Also erase every saved version of the board, so nothing can be restored. Default false.'),
        confirm: confirmParam,
      }),
      outputSchema: z.object({ board: z.string(), deleted: z.boolean(), purged: z.boolean() }),
      annotations: DESTRUCTIVE,
    },
    async (args, ctx) =>
      guard(async () => {
        const { board, purge } = args;
        let expected: number | undefined;
        let current: BoardT | null = null;
        try {
          current = await getBoard(board);
        } catch {
          // A file broken by hand can still be deleted; it is just not worth a confirmation.
        }
        if (current) {
          const answer = await confirm(ctx, {
            tool: 'board_delete',
            board,
            version: current.version,
            args,
            message: `Delete the board "${current.title}" (${current.cards.length} card(s))${purge ? ' and erase its whole history' : ''}?`,
          });
          if (answer.status === 'ask' || answer.status === 'refused') return answer.result;
          if (answer.status === 'declined') return declined(`deleting "${board}"`);
          // Checked inside the board lock by deleteBoard: a write queued before the delete fails it.
          if (answer.status === 'confirmed') expected = answer.version;
        }
        let deleted: boolean;
        try {
          deleted = await deleteBoard(board, { purge, expectedVersion: expected });
        } catch (error) {
          if (error instanceof VersionConflictError) return fail(`Board "${board}" changed after the user confirmed; nothing was deleted. Call board_delete again.`);
          throw error;
        }
        const result = { board, deleted, purged: purge };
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
        '(automatic source refreshes and writes that change nothing save none). reason and author describe the change that replaced each version ("user": the user answered on the page). ' +
        'Returns the latest 20 unless you pass "limit". Restore one with board_restore.',
      inputSchema: z.strictObject({
        board: boardParam,
        limit: z.number().int().min(1).max(HISTORY_LIMIT).default(20).describe(`How many versions to list, newest first (1 to ${HISTORY_LIMIT}). Default 20.`),
      }),
      outputSchema: z.object({
        board: z.string(),
        versions: z.array(
          z.object({
            version: z.number().int(),
            savedAt: z.string(),
            reason: z.enum(['write', 'user', 'delete']),
            title: z.string(),
            cardCount: z.number().int(),
            author: z.string().optional(),
          }),
        ),
      }),
      annotations: READ,
    },
    async ({ board, limit }) =>
      guard(async () => {
        const versions = (await boardHistory(board, limit)).map(({ version, savedAt, reason, title, cardCount, author }) => ({
          version,
          savedAt,
          reason,
          title,
          cardCount,
          ...(author !== undefined && { author }),
        }));
        const result = { board, versions };
        const message = versions.length ? `${versions.length} saved version(s) of "${board}".` : `No saved version of "${board}".`;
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

  server.registerTool(
    'board_report',
    {
      title: 'Report agent progress',
      description:
        'Post your progress on a long task in one call, without reading the board first: the "agents" section gets your line in the status card (agents-status), ' +
        `your bar in the progress card when you give total (agents-progress), an entry in the journal (agents-journal, last ${AGENTS_JOURNAL_KEEP} kept) and your links (agents-links). ` +
        'Several agents can report on the same board. States: running (info), done (ok), failed (error), blocked (warning: you need the user).',
      inputSchema: z.strictObject({
        board: boardParam,
        agent: Id.describe('Your agent id, e.g. "tests" or "refactor-api".'),
        state: z.enum(AGENT_STATES),
        step: z.number().int().min(0).optional().describe('Steps done so far.'),
        total: z.number().int().min(1).optional().describe('Total steps, for the progress bar.'),
        message: z.string().min(1).max(1000).describe('What you are doing or what happened, one or two sentences.'),
        links: z
          .array(z.strictObject({ label: z.string().min(1).max(200), href: z.string().max(2048).describe('http(s) URL, /path, card:<id> or board:<id>.') }))
          .max(10)
          .optional(),
      }),
      outputSchema: WriteResult,
      // Not PATCH: it only upserts the caller's own line, bar and links and appends one bounded
      // journal entry, nothing a user would want confirmed on every progress report.
      annotations: { ...WRITE, idempotentHint: false },
    },
    async ({ board, ...report }) =>
      guard(async () => written(`Progress of "${report.agent}" reported on "${board}".`, await reportAgent(board, report))),
  );

  server.registerTool(
    'board_feedback',
    {
      title: 'Read user feedback',
      description:
        'What the user did on the board page: cards or items they acknowledged (alerts, error lines, statuses) and prompt cards they answered. ' +
        '"since" (ISO date-time) keeps only newer feedback. An ack on a log line carries the line ({text, level?, time?}), or stale: true once it left the log. ' +
        'An ack lasts while its problem does: it goes when the card is removed or its alert or status item changes status. Acknowledged problems are known to the user: do not alert about them again.',
      inputSchema: z.strictObject({ board: boardParam, since: isoTime.optional().describe('Only feedback after this time.') }),
      annotations: READ,
    },
    async ({ board, since }) =>
      guard(async () => {
        const state = await getBoard(board);
        const after = since === undefined ? 0 : Date.parse(since);
        const acks = liveFeedback(state, listFeedback(board)).filter((f) => Date.parse(f.at) > after);
        const answers = (state?.cards ?? []).flatMap((c) =>
          c.content.type === 'prompt' && c.content.answer && Date.parse(c.content.answer.at) > after ? [{ card: c.id, title: c.title, values: c.content.answer.values, at: c.content.answer.at }] : [],
        );
        return ok(`${acks.length} acknowledgement(s), ${answers.length} answer(s) on "${board}".`, { board, acks, answers });
      }),
  );

  server.registerTool(
    'board_await_answer',
    {
      title: 'Wait for the user to answer',
      description:
        `Wait until the user answers a prompt card (put one with board_put_cards first), at most timeoutSec seconds (up to ${AWAIT_MAX_SECONDS}). ` +
        'Returns the answer values, or answered: false on timeout: then call it again or carry on. Tell the user where to answer (the board URL) before waiting. ' +
        'Returns at once when the card is already answered: to ask again, use a new card id or patch its content with {"state": null, "answer": null}. Not available in a workspace (read-only pages).',
      inputSchema: z.strictObject({
        board: boardParam,
        card: Id.describe('Id of the prompt card.'),
        timeoutSec: z.number().int().min(1).max(AWAIT_MAX_SECONDS).default(120).describe(`Seconds to wait, 1 to ${AWAIT_MAX_SECONDS}. Default 120.`),
      }),
      annotations: READ,
    },
    async ({ board, card, timeoutSec }, ctx) => (currentWorkspace() ? fail(WORKSPACE_PROMPT) : guard(() => awaitAnswer(board, card, timeoutSec * 1000, ctx))),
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
      const board = await readResourceBoard(uri.href, id);
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(board, null, 2) }] };
    },
  );

  server.registerResource(
    'board-markdown',
    new ResourceTemplate('board://{id}/markdown', { list: undefined }),
    { title: 'Board as Markdown', description: 'A local board as Markdown, as board_snapshot returns it.', mimeType: 'text/markdown' },
    async (uri, { id }) => {
      const board = await readResourceBoard(uri.href, id);
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: toMarkdown(board, { url: boardUrl(board.id) }) }] };
    },
  );

  server.registerResource(
    'board-feedback',
    new ResourceTemplate('board://{id}/feedback', { list: undefined }),
    { title: 'Board feedback', description: 'Cards and items the user acknowledged on a board.', mimeType: 'application/json' },
    async (uri, { id }) => {
      const board = await readResourceBoard(uri.href, id);
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(liveFeedback(board, listFeedback(board.id))) }] };
    },
  );

  return server;
}

/** Not-found has its own error code, so clients can tell a missing board from a server failure. */
async function readResourceBoard(uri: string, id: unknown): Promise<BoardT> {
  const board = Id.safeParse(id).success ? await getBoard(String(id)).catch(() => null) : null;
  if (!board) throw new ResourceNotFoundError(uri);
  return board;
}

/** Progress notifications this often keep long waits alive through clients and proxies with idle timeouts. */
const PROGRESS_EVERY_MS = 15_000;

/**
 * Waits for a prompt card to be answered: subscribes first, then checks the current state, so an
 * answer landing in between is not missed. Ends on the answer, the timeout, the card going away,
 * or the client cancelling the call.
 */
async function awaitAnswer(boardId: string, cardId: string, timeoutMs: number, ctx: ServerContext): Promise<CallToolResult> {
  type Outcome = { card: CardT } | { gone: string } | { timeout: true };
  const check = (board: BoardT | null): Outcome | null => {
    const card = board?.cards.find((c) => c.id === cardId);
    if (!card) return { gone: `Card "${cardId}" is not on board "${boardId}".` };
    if (card.content.type !== 'prompt') return { gone: `Card "${cardId}" is a ${card.content.type} card, not a prompt.` };
    return card.content.state === 'answered' ? { card } : null;
  };
  const started = Date.now();
  // Bracket access: the protocol names it _meta, which the underscore lint rule would flag.
  const token = ctx.mcpReq['_meta']?.progressToken;
  let settle!: (outcome: Outcome) => void;
  const outcome = new Promise<Outcome>((resolve) => (settle = resolve));
  const unsubscribe = subscribe(boardId, (board) => {
    const result = check(board);
    if (result) settle(result);
  });
  const timer = setTimeout(() => settle({ timeout: true }), timeoutMs);
  const onAbort = () => settle({ timeout: true });
  ctx.mcpReq.signal.addEventListener('abort', onAbort, { once: true });
  const ticker =
    token === undefined
      ? undefined
      : setInterval(() => {
          ctx.mcpReq
            .notify({ method: 'notifications/progress', params: { progressToken: token, progress: Date.now() - started, total: timeoutMs, message: 'Waiting for the user to answer' } })
            .catch(() => {});
        }, PROGRESS_EVERY_MS);
  try {
    const first = check(await getBoard(boardId));
    if (first) settle(first);
    const result = await outcome;
    if ('gone' in result) return fail(result.gone);
    if ('timeout' in result) {
      return ok(`No answer after ${Math.round((Date.now() - started) / 1000)} s. Call board_await_answer again to keep waiting, or carry on without it.`, { board: boardId, card: cardId, answered: false });
    }
    const content = result.card.content as Extract<CardT['content'], { type: 'prompt' }>;
    return ok(`The user answered "${result.card.title}".`, { board: boardId, card: cardId, answered: true, values: content.answer?.values ?? {}, at: content.answer?.at });
  } finally {
    unsubscribe();
    clearTimeout(timer);
    clearInterval(ticker);
    ctx.mcpReq.signal.removeEventListener('abort', onAbort);
  }
}
