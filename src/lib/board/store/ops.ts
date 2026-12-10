import 'server-only';
import { access, readdir, rm } from 'node:fs/promises';
import { issues } from '@/lib/zod-issues';
import { applyArrayOps, PatchError, type CardPatch, type CardPatchOp } from '../card-patch';
import { cardsEqual, jsonEqual, sameCardContent } from '../equal';
import { clearFeedback } from '../feedback';
import { closeHistory, listVersions, purgeVersions, readVersion, type HistoryEntry } from '../history';
import {
  Board,
  Card,
  CardContent,
  checkPromptAnswer,
  Id,
  PromptAnswerValues,
  type BoardSummary,
  type BoardT,
  type CardInputT,
  type CardT,
  type PromptAnswerValuesT,
  type SectionT,
  type StatusT,
} from '../schema';
import { allStates, BoardError, checkId, dataDir, emit, fileOf, now, saveVersion, serialized, state, VersionConflictError } from './io';
import { emptyBoard, mutate, requireBoard, type WriteOptions } from './mutate';
import { ensureDir, load } from './watch';

/** The public reads and writes of the store, each one a Change run through mutate(). */

/**
 * Builds the stored card for an input. A card resent unchanged keeps its updatedAt: the page
 * redraws cards by updatedAt and the live patch then leaves it out. A card with staleAfter is the
 * exception: the page measures staleness from updatedAt, so resending it confirms it is current.
 */
function toCard(board: BoardT, input: CardInputT, at: string, as?: string, warn: (message: string) => void = () => {}): CardT {
  if (input.section && !board.sections.some((s) => s.id === input.section)) {
    const known = board.sections.map((s) => s.id).join(', ') || 'none';
    throw new BoardError(
      `Card "${input.id}": unknown section "${input.section}". Add it to "sections" in the same board_apply call, or declare it with board_configure (known: ${known}).`,
    );
  }
  // A writer that says who it is owns the cards it adds without naming an owner: that is what lets
  // prune and the owner check of "as" tell its cards from the others'.
  if (as !== undefined && input.owner === undefined) input = { ...input, owner: as };
  const previous = board.cards.find((c) => c.id === input.id);
  if (input.content.type === 'prompt') input = { ...input, content: ownPromptState(input.id, previous?.content, input.content, warn) };
  if (previous && input.staleAfter === undefined && sameCardContent(previous, input)) return previous;
  return { ...input, updatedAt: at };
}

type PromptT = Extract<CardT['content'], { type: 'prompt' }>;

/** A prompt without the part the user writes: what the agent asks. */
function question({ state: _state, answer: _answer, ...rest }: PromptT) {
  return rest;
}

/**
 * state and answer of a prompt are the user's: only answerPrompt writes them. Otherwise any writer
 * (another agent, a source) could make board_await_answer report consent the user never gave.
 * A prompt resent with the same question keeps the user's answer (rebuilding a board with
 * board_apply must not erase it); a different question is a new one and opens again.
 */
function ownPromptState(id: string, previous: CardT['content'] | undefined, input: PromptT, warn: (message: string) => void): PromptT {
  const asked = question(input);
  const before = previous?.type === 'prompt' && previous.answer ? previous : undefined;
  const kept: PromptT = before && jsonEqual(question(before), asked) ? { ...asked, state: 'answered', answer: before.answer } : asked;
  if ((input.state !== undefined || input.answer !== undefined) && !jsonEqual(input.answer, kept.answer)) {
    warn(`Prompt "${id}": state and answer were ignored, only the user's answer on the page sets them.`);
  }
  if (before && kept.answer) {
    warn(`Kept the user's answer to prompt "${id}". To ask again, use a new card id or patch its content with {"state": null, "answer": null}.`);
  } else if (before) {
    warn(`Prompt "${id}" changed, so it is open again: the user's previous answer was dropped.`);
  }
  return kept;
}

function upsertCard(board: BoardT, card: CardT) {
  const index = board.cards.findIndex((c) => c.id === card.id);
  if (index >= 0) board.cards[index] = card;
  else board.cards.push(card);
}

export interface BoardConfig {
  title?: string;
  subtitle?: string | null;
  columns?: number;
  sections?: SectionT[];
  /** null ends the presentation. */
  present?: BoardT['present'] | null;
}

function applyConfig(board: BoardT, config: BoardConfig, warn: (message: string) => void) {
  if (config.title !== undefined) board.title = config.title;
  if (config.subtitle === null) delete board.subtitle;
  else if (config.subtitle !== undefined) board.subtitle = config.subtitle;
  if (config.columns !== undefined) board.columns = config.columns;
  if (config.sections !== undefined) {
    board.sections = config.sections;
    const known = new Set(config.sections.map((s) => s.id));
    // Cards whose section disappeared move to the top group instead of vanishing.
    const moved: string[] = [];
    for (const card of board.cards) {
      if (card.section && !known.has(card.section)) {
        delete card.section;
        moved.push(card.id);
      }
    }
    if (moved.length) warn(`Cards moved to the top group because their section was removed: ${moved.join(', ')}.`);
  }
  if (config.present === null) delete board.present;
  else if (config.present !== undefined) board.present = config.present;
  const presented = board.present?.section;
  if (presented !== undefined && !board.sections.some((s) => s.id === presented)) {
    // Only reachable when "sections" dropped the presented one: an explicit unknown section is a mistake to report.
    if (config.present?.section === presented) {
      throw new BoardError(`present.section "${presented}" is not a section of the board (sections: ${board.sections.map((s) => s.id).join(', ') || 'none'}).`);
    }
    delete board.present!.section;
    warn(`The presentation now shows the whole board: its section "${presented}" was removed.`);
  }
}

// ---------- reads ----------

export async function getBoard(id: string): Promise<BoardT | null> {
  return load(checkId(id));
}

export async function listBoards(): Promise<BoardSummary[]> {
  await ensureDir();
  const files = (await readdir(/*turbopackIgnore: true*/ dataDir())).filter((f) => f.endsWith('.json'));
  const boards = await Promise.all(
    files.map(async (f) => {
      const id = f.slice(0, -'.json'.length);
      if (!Id.safeParse(id).success) return null;
      try {
        return await load(id);
      } catch {
        return null;
      }
    }),
  );
  return boards
    .filter((b): b is BoardT => b !== null)
    .map((b) => ({ id: b.id, title: b.title, subtitle: b.subtitle, updatedAt: b.updatedAt, cardCount: b.cards.length }))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// ---------- writes ----------

export async function configureBoard(id: string, config: BoardConfig, opts?: WriteOptions) {
  return mutate(
    id,
    (current, warn) => {
      const board = current ?? emptyBoard(id);
      applyConfig(board, config, warn);
      return board;
    },
    opts,
  );
}

export async function putCards(id: string, cards: CardInputT[], opts?: WriteOptions) {
  return mutate(
    id,
    (current, warn) => {
      const board = current ?? emptyBoard(id);
      const at = now();
      for (const input of cards) upsertCard(board, toCard(board, input, at, opts?.as, warn));
      return board;
    },
    opts,
  );
}

export interface ApplyInput extends BoardConfig {
  cards: CardInputT[];
  /** Remove every card not listed. Off by default: applying a partial list must not delete cards. */
  prune?: boolean;
}

/**
 * Settings and cards in one atomic write. Listed cards come first, in the given order; the
 * others keep their relative order after them, unless prune removes them.
 */
export async function applyBoard(id: string, input: ApplyInput, opts?: WriteOptions) {
  const ids = input.cards.map((c) => c.id);
  const repeated = [...new Set(ids.filter((cid, i) => ids.indexOf(cid) !== i))];
  if (repeated.length) throw new BoardError(`Cards listed more than once: ${repeated.join(', ')}.`);
  return mutate(
    id,
    (current, warn) => {
      const board = current ?? emptyBoard(id);
      const { cards, prune, ...config } = input;
      applyConfig(board, config, warn);
      const at = now();
      const listed = cards.map((card) => toCard(board, card, at, opts?.as, warn));
      const keep = new Set(ids);
      // With "as", prune only takes the writer's own cards: other agents' cards on a shared board stay.
      const pruned = new Set(prune ? prunedCards(board, ids, opts) : []);
      board.cards = [...listed, ...board.cards.filter((c) => !keep.has(c.id) && !pruned.has(c.id))];
      return board;
    },
    opts,
  );
}

/** The cards an apply with prune would remove (for a confirmation before doing it). */
export function prunedCards(board: BoardT | null, listed: string[], opts: Pick<WriteOptions, 'as' | 'force'> = {}): string[] {
  const keep = new Set(listed);
  return (board?.cards ?? []).filter((c) => !keep.has(c.id) && (opts.as === undefined || opts.force || c.owner === opts.as)).map((c) => c.id);
}

/** Merges a content patch and array ops, then checks the result against the card's own type. */
function patchContent(card: CardT, patch: Record<string, unknown> | undefined, ops: CardPatch['ops'], warn: (message: string) => void): CardT['content'] {
  if (patch?.type !== undefined && patch.type !== card.content.type) {
    throw new BoardError(`board_patch_card cannot change a card's type (${card.content.type} → ${String(patch.type)}); use board_put_cards to replace it.`);
  }
  const merged: Record<string, unknown> = { ...card.content };
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  try {
    if (ops?.length) applyArrayOps(merged, ops);
  } catch (error) {
    if (error instanceof PatchError) throw new BoardError(`Card "${card.id}" (${card.content.type}): ${error.message}`);
    throw error;
  }
  if (card.content.type === 'prompt') patchPromptState(card.id, card.content, merged, patch, warn);
  const parsed = CardContent.safeParse(merged);
  if (!parsed.success) throw new BoardError(`Card "${card.id}" (${card.content.type}): ${issues(parsed.error)}`);
  return parsed.data;
}

/**
 * The patch side of ownPromptState: a writer may clear the answer (null, to ask again) but never set
 * one, and a prompt whose question changed opens again instead of keeping an answer to another question.
 */
function patchPromptState(id: string, before: PromptT, merged: Record<string, unknown>, patch: Record<string, unknown> | undefined, warn: (message: string) => void) {
  for (const key of ['state', 'answer'] as const) {
    if (patch?.[key] !== undefined && patch[key] !== null) {
      throw new BoardError(`Card "${id}" (prompt): "${key}" is written by the board when the user answers. Patch it to null to ask again.`);
    }
  }
  const cleared = patch?.state === null || patch?.answer === null;
  const changed = !jsonEqual(question(merged as PromptT), question(before));
  if (cleared || (before.answer && changed)) {
    delete merged.state;
    delete merged.answer;
    if (before.answer && !cleared) warn(`Prompt "${id}" changed, so it is open again: the user's previous answer was dropped.`);
  }
}

function patchOne(board: BoardT, id: string, { card: cardId, content, ops, ...fields }: CardPatchOp, at: string, warn: (message: string) => void) {
  const index = board.cards.findIndex((c) => c.id === cardId);
  const card = board.cards[index];
  if (!card) throw new BoardError(`Card "${cardId}" is not on board "${id}". Cards: ${board.cards.map((c) => c.id).join(', ') || 'none'}.`);
  if (fields.section && !board.sections.some((s) => s.id === fields.section)) {
    throw new BoardError(`Unknown section "${fields.section}". Known: ${board.sections.map((s) => s.id).join(', ') || 'none'}.`);
  }
  const next: Record<string, unknown> = { ...card, updatedAt: at };
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) delete next[key];
    else if (value !== undefined) next[key] = value;
  }
  if (content || ops?.length) next.content = patchContent(card, content, ops, warn);
  // Envelope fields are checked here, so the error names the card instead of a board index.
  const parsed = Card.safeParse(next);
  if (!parsed.success) throw new BoardError(`Card "${cardId}": ${issues(parsed.error)}`);
  // A patch that changes nothing keeps the card as it was, like a card resent unchanged, so the write
  // is empty and keeps the board version. staleAfter is the exception: sending it means "fresh now".
  if (fields.staleAfter === undefined && sameCardContent(card, parsed.data)) return;
  board.cards[index] = parsed.data;
}

/** Several partial card updates in one write: one invalid patch writes nothing. */
export async function patchCards(id: string, patches: CardPatchOp[], opts?: WriteOptions) {
  return mutate(
    id,
    (current, warn) => {
      const board = requireBoard(id, current);
      const at = now();
      for (const patch of patches) patchOne(board, id, patch, at, warn);
      return board;
    },
    opts,
  );
}

export async function patchCard(id: string, cardId: string, patch: CardPatch, opts?: WriteOptions) {
  return patchCards(id, [{ ...patch, card: cardId }], opts);
}

export async function moveCards(id: string, order: string[], opts?: WriteOptions) {
  return mutate(
    id,
    (current) => {
      const board = requireBoard(id, current);
      const byId = new Map(board.cards.map((c) => [c.id, c]));
      // A repeated id would otherwise put the same card on the board twice.
      const ids = [...new Set(order)];
      const unknown = ids.filter((cid) => !byId.has(cid));
      if (unknown.length) throw new BoardError(`Unknown cards: ${unknown.join(', ')}.`);
      const listed = ids.map((cid) => byId.get(cid)!);
      const rest = board.cards.filter((c) => !ids.includes(c.id));
      board.cards = [...listed, ...rest];
      return board;
    },
    opts,
  );
}

export async function removeCards(id: string, cardIds: string[], opts?: WriteOptions) {
  let removed: string[] = [];
  const board = await mutate(
    id,
    (current) => {
      const b = requireBoard(id, current);
      removed = b.cards.filter((c) => cardIds.includes(c.id)).map((c) => c.id);
      b.cards = b.cards.filter((c) => !cardIds.includes(c.id));
      return b;
    },
    opts,
  );
  return { board, removed, missing: cardIds.filter((c) => !removed.includes(c)) };
}

export async function clearBoard(id: string, keepSections: boolean, opts?: WriteOptions) {
  return mutate(
    id,
    (current) => {
      const board = requireBoard(id, current);
      board.cards = [];
      if (!keepSections) board.sections = [];
      return board;
    },
    opts,
  );
}

// ---------- agent reports ----------

export const AGENT_STATES = ['running', 'done', 'failed', 'blocked'] as const;
export type AgentState = (typeof AGENT_STATES)[number];
export const AGENTS_SECTION = 'agents';
export const AGENTS_CARDS = { status: 'agents-status', progress: 'agents-progress', journal: 'agents-journal', links: 'agents-links' } as const;
/** Journal entries kept: enough for a long session, bounded so the card stays light. */
export const AGENTS_JOURNAL_KEEP = 200;
const AGENTS_LINKS_KEEP = 50;
const STATE_STATUS: Record<AgentState, StatusT> = { running: 'info', done: 'ok', failed: 'error', blocked: 'warning' };

export interface AgentReport {
  agent: string;
  state: AgentState;
  step?: number;
  total?: number;
  message: string;
  links?: { label: string; href: string }[];
}

/** Replaces the element with the same key or appends it. */
function upsertBy<T extends Record<string, unknown>>(items: T[], key: keyof T, item: T): T[] {
  const index = items.findIndex((i) => i[key] === item[key]);
  return index >= 0 ? items.with(index, item) : [...items, item];
}

function contentOf<T extends CardT['content']['type']>(board: BoardT, id: string, type: T): Extract<CardT['content'], { type: T }> | undefined {
  const content = board.cards.find((c) => c.id === id)?.content;
  return content?.type === type ? (content as Extract<CardT['content'], { type: T }>) : undefined;
}

/**
 * One agent's progress report, as one atomic write in the "agents" section: its line in the status
 * card, its bar in the progress card (when it gives a total), an entry in the journal and its links.
 * Several agents report on the same board without reading it first: every card is upserted by agent.
 */
export async function reportAgent(id: string, report: AgentReport, opts?: WriteOptions) {
  return mutate(
    id,
    (current) => {
      const board = current ?? emptyBoard(id);
      if (!board.sections.some((s) => s.id === AGENTS_SECTION)) board.sections.push({ id: AGENTS_SECTION, title: 'Agents' });
      const at = now();
      const status = STATE_STATUS[report.state];
      const statusItems = upsertBy(contentOf(board, AGENTS_CARDS.status, 'status')?.items ?? [], 'label', {
        label: report.agent,
        status,
        detail: report.message,
        updatedAt: at,
      });
      const worst = statusItems.some((i) => i.status === 'error') ? 'error' : statusItems.some((i) => i.status === 'warning') ? 'warning' : undefined;
      // A card the user already rearranged (title, span, section) keeps its envelope: only content and tone are the report's.
      const put = (card: CardInputT) => {
        const existing = board.cards.find((c) => c.id === card.id);
        let input: CardInputT = card;
        if (existing) {
          const { updatedAt: _updatedAt, tone: _tone, ...envelope } = existing;
          input = { ...envelope, content: card.content, ...(card.tone && { tone: card.tone }) };
          if (card.id !== AGENTS_CARDS.status && existing.tone) input.tone = existing.tone;
          if (input.section && !board.sections.some((s) => s.id === input.section)) delete input.section;
        }
        upsertCard(board, toCard(board, input, at));
      };
      put({ id: AGENTS_CARDS.status, title: 'Agents', section: AGENTS_SECTION, span: 6, ...(worst && { tone: worst }), content: { type: 'status', items: statusItems } });

      const progress = contentOf(board, AGENTS_CARDS.progress, 'progress')?.items ?? [];
      const known = progress.find((i) => i.label === report.agent);
      if (report.total !== undefined || known) {
        const max = report.total ?? known?.max ?? 100;
        const value = Math.min(report.step ?? (report.state === 'done' ? max : (known?.value ?? 0)), max);
        put({
          id: AGENTS_CARDS.progress,
          title: 'Avancement',
          section: AGENTS_SECTION,
          span: 6,
          content: { type: 'progress', items: upsertBy(progress, 'label', { label: report.agent, value, max, status, valueLabel: `${value} / ${max}` }) },
        });
      }

      const step = report.step !== undefined ? ` (${report.step}${report.total !== undefined ? `/${report.total}` : ''})` : '';
      const events = [
        ...(contentOf(board, AGENTS_CARDS.journal, 'timeline')?.events ?? []),
        { time: at, label: `${report.agent} · ${report.state}${step}`, description: report.message, status },
      ].slice(-AGENTS_JOURNAL_KEEP);
      put({ id: AGENTS_CARDS.journal, title: 'Journal des agents', section: AGENTS_SECTION, span: 12, content: { type: 'timeline', events } });

      if (report.links?.length) {
        let items = contentOf(board, AGENTS_CARDS.links, 'list')?.items ?? [];
        for (const link of report.links) items = upsertBy(items, 'href', { label: link.label, href: link.href, meta: report.agent });
        put({ id: AGENTS_CARDS.links, title: 'Liens', section: AGENTS_SECTION, span: 6, content: { type: 'list', items: items.slice(-AGENTS_LINKS_KEEP) } });
      }
      return board;
    },
    { author: report.agent, ...opts },
  );
}

// ---------- prompt answers ----------

/** The user's answer cannot be stored: the card is not an open prompt (HTTP 409), or the values are wrong (400). */
export class AnswerError extends BoardError {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
  }
}

/**
 * Stores the user's answer to a prompt card through the normal write path (history reason "user"),
 * so agents waiting with board_await_answer see it like any other change. Checked inside the lock:
 * two answers sent at once cannot both win.
 */
export async function answerPrompt(id: string, cardId: string, values: unknown): Promise<CardT> {
  const parsed = PromptAnswerValues.safeParse(values);
  if (!parsed.success) throw new AnswerError(`Invalid answer: ${issues(parsed.error)}`, 400);
  const answer: PromptAnswerValuesT = parsed.data;
  const board = await mutate(
    id,
    (current) => {
      if (!current) throw new AnswerError(`Board "${id}" does not exist.`, 404);
      const index = current.cards.findIndex((c) => c.id === cardId);
      const card = current.cards[index];
      if (!card) throw new AnswerError(`Card "${cardId}" is not on board "${id}".`, 404);
      if (card.content.type !== 'prompt') throw new AnswerError(`Card "${cardId}" is a ${card.content.type} card, not a prompt.`, 409);
      if (card.content.state === 'answered') throw new AnswerError(`Card "${cardId}" has already been answered.`, 409);
      const problems = checkPromptAnswer(card.content.fields, answer);
      if (problems.length) throw new AnswerError(problems.join(' '), 400);
      const at = now();
      current.cards[index] = { ...card, updatedAt: at, content: { ...card.content, state: 'answered', answer: { values: answer, at } } };
      return current;
    },
    { reason: 'user', author: 'user' },
  );
  return board.cards.find((c) => c.id === cardId)!;
}

/** Saved versions of a board, newest first (each is the state a later write replaced). */
export async function boardHistory(id: string, limit?: number): Promise<HistoryEntry[]> {
  return listVersions(checkId(id), limit);
}

/**
 * Puts a saved version back as a new version: the state it replaces is saved too, so a restore
 * can itself be undone. Works on a deleted board as well.
 */
export async function restoreBoard(id: string, version: number, opts?: WriteOptions) {
  checkId(id);
  const raw = readVersion(id, version);
  if (raw === null) throw new BoardError(`Board "${id}" has no saved version ${version}. List them with board_history.`);
  const parsed = Board.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new BoardError(`Saved version ${version} of board "${id}" is no longer valid: ${issues(parsed.error)}`);
  const snapshot = parsed.data;
  return mutate(
    id,
    (current) => {
      const at = now();
      const before = new Map((current?.cards ?? []).map((c) => [c.id, c]));
      // The page redraws cards by updatedAt: a restored card that differs from the shown one needs a new one.
      for (const card of snapshot.cards) if (!cardsEqual(before.get(card.id), card)) card.updatedAt = at;
      return { ...snapshot, id };
    },
    opts,
    'restore',
  );
}

export interface DeleteOptions {
  /** Also forget every saved version: otherwise the last one stays restorable. */
  purge?: boolean;
  /**
   * Delete only if the board is still at this version (the one the user confirmed). Checked inside
   * the board lock, so a write queued before the delete cannot slip in between check and delete.
   */
  expectedVersion?: number;
}

/** Deletes the file without parsing it, so a board broken by a hand edit can still be removed. */
export async function deleteBoard(id: string, opts: DeleteOptions = {}): Promise<boolean> {
  checkId(id);
  return serialized(id, async () => {
    const existed = await access(fileOf(id)).then(
      () => true,
      () => false,
    );
    if (opts.expectedVersion !== undefined) {
      const version = existed ? ((await load(id).catch(() => null))?.version ?? 0) : 0;
      if (version !== opts.expectedVersion) {
        throw new VersionConflictError(`Board "${id}" changed (version ${version}, you expected ${opts.expectedVersion}); nothing was deleted.`);
      }
    }
    if (opts.purge) {
      // Unlike saving a version, a failed purge must fail the call: the user relies on it.
      try {
        purgeVersions(id);
      } catch (error) {
        throw new BoardError(`Could not purge the history of board "${id}": ${(error as Error).message}`);
      }
    } else if (existed) {
      try {
        const board = await load(id);
        // saveVersion files it above the highest saved version, never over an existing row.
        if (board) saveVersion(board, 'delete');
      } catch {
        // A broken file has no version to keep; it is still deleted.
      }
    }
    state.written.delete(id);
    if (existed) await rm(fileOf(id), { force: true });
    state.cache.set(id, null);
    emit(id, null);
    try {
      clearFeedback(id);
    } catch (error) {
      console.error(`[board] could not clear the feedback of ${id}:`, (error as Error).message);
    }
    return existed;
  });
}

/** Stops the file watcher and forgets cached state (tests, clean shutdown). */
export async function disposeStore(): Promise<void> {
  // Every workspace's state too: each holds its own watcher and timers.
  for (const s of allStates()) {
    s.watcher?.close();
    s.watcher = undefined;
    for (const timer of s.timers.values()) clearTimeout(timer);
    s.timers.clear();
    await Promise.allSettled(s.locks.values());
    s.emitter.removeAllListeners();
    s.cache.clear();
    s.written.clear();
    s.locks.clear();
  }
  closeHistory();
}
