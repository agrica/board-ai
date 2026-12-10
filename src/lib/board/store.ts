import 'server-only';
import { EventEmitter } from 'node:events';
import { watch, type FSWatcher } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applyArrayOps, PatchError, type CardPatch, type CardPatchOp } from './card-patch';
import { diffBoards, type BoardPatch } from './diff';
import { closeHistory, latestVersion, listVersions, purgeVersions, readVersion, recordVersion, type HistoryEntry } from './history';
import { Board, Card, CardContent, Id, type BoardSummary, type BoardT, type CardInputT, type CardT, type SectionT } from './schema';

export type { BoardPatch } from './diff';
export type { ArrayOpT, CardPatch, CardPatchOp } from './card-patch';
export type { HistoryEntry } from './history';

/**
 * Local, file-backed board store.
 *
 * Each board is one JSON file in BOARD_DATA_DIR (default ./data/boards), so the
 * data never leaves the machine and can be read, diffed or edited by hand: a
 * hand edit is picked up by the watcher and pushed live like any other change.
 * Writes are serialized per board and atomic (temp file + rename).
 */

// Runtime data, not a build input: keep Turbopack from tracing the project through this path.
export const DATA_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.BOARD_DATA_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), 'data', 'boards'));
const LIST_CHANNEL = '*';

/** patch is absent for hand edits, deletes and restores: a full snapshot is simpler there. */
type Listener = (board: BoardT | null, patch?: BoardPatch) => void;

interface StoreState {
  cache: Map<string, BoardT | null>;
  /** Last JSON seen per board (our writes and hand edits already pushed), so repeated watcher events for it are ignored. */
  written: Map<string, string>;
  locks: Map<string, Promise<unknown>>;
  emitter: EventEmitter;
  watcher?: FSWatcher;
  /** Pending debounced reloads, cleared on dispose so none fires after the data folder is gone. */
  timers: Map<string, NodeJS.Timeout>;
}

// One store per process, kept across dev hot reloads.
const g = globalThis as typeof globalThis & { __boardStore?: StoreState };
const state: StoreState = (g.__boardStore ??= {
  cache: new Map(),
  written: new Map(),
  locks: new Map(),
  emitter: new EventEmitter().setMaxListeners(0),
  timers: new Map(),
});
state.timers ??= new Map(); // a state object kept from before this field existed (dev hot reload)

export class BoardError extends Error {}
/** A write whose expectedVersion no longer matches: callers retry on this class, not on the message. */
export class VersionConflictError extends BoardError {}

// Same reason as DATA_DIR: without it the instrumentation trace (sources runner) ships ./data and other JSON files.
const fileOf = (id: string) => path.join(/*turbopackIgnore: true*/ DATA_DIR, `${id}.json`);
const issues = (error: { issues: { path: PropertyKey[]; message: string }[] }) =>
  error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
const now = () => new Date().toISOString();

function checkId(id: string): string {
  const parsed = Id.safeParse(id);
  if (!parsed.success) throw new BoardError(`Invalid id "${id}": ${parsed.error.issues[0]?.message ?? 'bad format'}`);
  return parsed.data;
}

async function ensureDir() {
  await mkdir(DATA_DIR, { recursive: true });
  startWatcher();
}

/**
 * Parses a board file. Messages name the board, not the absolute path: they reach the model
 * and the browser, and the path would expose the local folder layout (user name included).
 */
function parseBoard(id: string, raw: string): BoardT {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new BoardError(`Board "${id}" (${id}.json) is not valid JSON: ${(error as Error).message}`);
  }
  const parsed = Board.safeParse(json);
  if (!parsed.success) throw new BoardError(`Board "${id}" (${id}.json) is not a valid board: ${issues(parsed.error)}`);
  return parsed.data;
}

async function readRaw(id: string): Promise<string | null> {
  try {
    return await readFile(fileOf(id), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function load(id: string): Promise<BoardT | null> {
  if (state.cache.has(id)) return state.cache.get(id) ?? null;
  watchSoon();
  const raw = await readRaw(id);
  const board = raw === null ? null : parseBoard(id, raw);
  // Reads run outside the board lock: a write may have cached a newer version while this file
  // read was pending, and putting the older content back would make the next write build on it.
  if (!state.cache.has(id)) state.cache.set(id, board);
  return state.cache.get(id) ?? null;
}

function emit(id: string, board: BoardT | null, patch?: BoardPatch) {
  // No trailing undefined argument: listeners without a patch see the same call as before patches existed.
  if (patch) state.emitter.emit(id, board, patch);
  else state.emitter.emit(id, board);
  state.emitter.emit(LIST_CHANNEL, null);
}

const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * On Windows, rename() onto a file that another process holds open (antivirus, indexer,
 * an editor) fails for a moment; retry for about a second before giving up.
 */
async function renameWithRetry(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (attempt >= 9 || !RETRYABLE.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
    }
  }
}

async function persist(board: BoardT) {
  await ensureDir();
  const json = `${JSON.stringify(board, null, 2)}\n`;
  const tmp = `${fileOf(board.id)}.${process.pid}.tmp`;
  const before = state.written.get(board.id);
  // Recorded before writing: fs.watch can fire before rename() resolves.
  state.written.set(board.id, json);
  try {
    await writeFile(tmp, json, 'utf8');
    await renameWithRetry(tmp, fileOf(board.id));
  } catch (error) {
    if (before === undefined) state.written.delete(board.id);
    else state.written.set(board.id, before);
    await rm(tmp, { force: true }).catch(() => {}); // best effort: the original error is the one to report
    throw new BoardError(`Could not save board "${board.id}": ${(error as Error).message}`);
  }
}

/** Runs `task` after every earlier task on the same board: writes and watcher reloads never interleave. */
function serialized<T>(id: string, task: () => Promise<T>): Promise<T> {
  const run = (state.locks.get(id) ?? Promise.resolve()).catch(() => {}).then(task);
  state.locks.set(id, run);
  return run;
}

export interface WriteOptions {
  /** Optimistic lock: the write fails if the board is no longer at this version (0 = does not exist). */
  expectedVersion?: number;
  /**
   * false skips saving the replaced version. For automated writers (sources ticking every few
   * seconds), which would otherwise push every agent version out of the bounded history.
   */
  history?: boolean;
}

/** What a write changed, for compact tool results. */
export interface WriteChanges {
  patch: BoardPatch;
  warnings: string[];
}

const changes = new WeakMap<BoardT, WriteChanges>();

/** The changes made by the write that returned `board` (undefined for a board that was not just written). */
export function changesOf(board: BoardT): WriteChanges | undefined {
  return changes.get(board);
}

/** History is a safety net: failing to record a version must not block the write itself. */
function saveVersion(board: BoardT, reason: HistoryEntry['reason']) {
  try {
    recordVersion(board, reason);
  } catch (error) {
    console.error(`[board] could not save history of ${board.id}:`, (error as Error).message);
  }
}

function lastSavedVersion(id: string): number {
  try {
    return latestVersion(id);
  } catch (error) {
    console.error(`[board] could not read history of ${id}:`, (error as Error).message);
    return 0;
  }
}

type Change = (board: BoardT | null, warn: (message: string) => void) => BoardT;

/** A restore must work on a file broken by hand: that is when a saved version is needed most. */
async function loadForWrite(id: string, kind: 'change' | 'restore'): Promise<BoardT | null> {
  try {
    return await load(id);
  } catch (error) {
    if (kind === 'restore' && error instanceof BoardError) return null;
    throw error;
  }
}

const isEmpty = (patch: BoardPatch) => !patch.settings && !patch.upsert && !patch.remove && !patch.order;

/** Applies one change to a board. A change the schema rejects writes nothing. */
async function mutate(id: string, change: Change, opts: WriteOptions = {}, kind: 'change' | 'restore' = 'change'): Promise<BoardT> {
  checkId(id);
  return serialized(id, async () => {
    let current = await loadForWrite(id, kind);
    const version = current?.version ?? 0;
    if (opts.expectedVersion !== undefined && opts.expectedVersion !== version) {
      throw new VersionConflictError(`Board "${id}" changed (version ${version}, you expected ${opts.expectedVersion}); read it again with board_get.`);
    }
    const warnings: string[] = [];
    const next = change(current ? structuredClone(current) : null, (message) => warnings.push(message));
    // History is keyed on (board, version): counting from the highest saved version keeps a board
    // created again after a delete, or a file replaced by an older copy, from overwriting saved rows.
    const saved = lastSavedVersion(id);
    if (current && current.version <= saved) current = { ...current, version: saved + 1 };
    const base = Math.max(current?.version ?? 0, saved);
    next.version = base + 1;
    next.updatedAt = now();
    const check = Board.safeParse(next);
    if (!check.success) throw new BoardError(`Change rejected, the board would be invalid: ${issues(check.error)}`);
    const patch = diffBoards(current ?? { ...emptyBoard(id), version: base }, check.data);
    const cached = state.cache.get(id);
    // A write that changes nothing (a hook resending the same cards) keeps the version and the
    // history: otherwise repeated no-op writes would push real versions out of it.
    if (current && cached && isEmpty(patch)) {
      changes.set(cached, { patch: { ...patch, version: cached.version }, warnings });
      return cached;
    }
    if (current && opts.history !== false) saveVersion(current, 'write');
    // The parsed copy, not `next`: it carries the schema's view of the board, nothing more.
    await persist(check.data);
    state.cache.set(id, check.data);
    changes.set(check.data, { patch, warnings });
    emit(id, check.data, current && kind === 'change' && current.version === version ? patch : undefined);
    return check.data;
  });
}

function emptyBoard(id: string): BoardT {
  const at = now();
  return { id, title: id, columns: 12, sections: [], cards: [], createdAt: at, updatedAt: at, version: 0 };
}

function requireBoard(id: string, board: BoardT | null): BoardT {
  if (!board) throw new BoardError(`Board "${id}" does not exist. Create it with board_configure, board_apply or board_put_cards.`);
  return board;
}

/** Key-order-insensitive JSON, so a card resent as-is is recognized whatever order its fields came in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).toSorted(([a], [b]) => a.localeCompare(b))) : v,
  );
}

/**
 * Builds the stored card for an input. A card resent unchanged keeps its updatedAt: the page
 * redraws cards by updatedAt and the live patch then leaves it out. A card with staleAfter is the
 * exception: the page measures staleness from updatedAt, so resending it confirms it is current.
 */
function toCard(board: BoardT, input: CardInputT, at: string): CardT {
  if (input.section && !board.sections.some((s) => s.id === input.section)) {
    const known = board.sections.map((s) => s.id).join(', ') || 'none';
    throw new BoardError(
      `Card "${input.id}": unknown section "${input.section}". Add it to "sections" in the same board_apply call, or declare it with board_configure (known: ${known}).`,
    );
  }
  const previous = board.cards.find((c) => c.id === input.id);
  if (previous && input.staleAfter === undefined) {
    const { updatedAt: _updatedAt, ...rest } = previous;
    if (canonical(rest) === canonical(input)) return previous;
  }
  return { ...input, updatedAt: at };
}

function upsertCard(board: BoardT, card: CardT) {
  const index = board.cards.findIndex((c) => c.id === card.id);
  if (index >= 0) board.cards[index] = card;
  else board.cards.push(card);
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
}

// ---------- reads ----------

export async function getBoard(id: string): Promise<BoardT | null> {
  return load(checkId(id));
}

export async function listBoards(): Promise<BoardSummary[]> {
  await ensureDir();
  const files = (await readdir(/*turbopackIgnore: true*/ DATA_DIR)).filter((f) => f.endsWith('.json'));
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

export interface BoardConfig {
  title?: string;
  subtitle?: string | null;
  columns?: number;
  sections?: SectionT[];
}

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
    (current) => {
      const board = current ?? emptyBoard(id);
      const at = now();
      for (const input of cards) upsertCard(board, toCard(board, input, at));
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
      const listed = cards.map((card) => toCard(board, card, at));
      const keep = new Set(ids);
      board.cards = [...listed, ...(prune ? [] : board.cards.filter((c) => !keep.has(c.id)))];
      return board;
    },
    opts,
  );
}

/** Merges a content patch and array ops, then checks the result against the card's own type. */
function patchContent(card: CardT, patch: Record<string, unknown> | undefined, ops: CardPatch['ops']): CardT['content'] {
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
  const parsed = CardContent.safeParse(merged);
  if (!parsed.success) throw new BoardError(`Card "${card.id}" (${card.content.type}): ${issues(parsed.error)}`);
  return parsed.data;
}

function patchOne(board: BoardT, id: string, { card: cardId, content, ops, ...fields }: CardPatchOp, at: string) {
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
  if (content || ops?.length) next.content = patchContent(card, content, ops);
  // Envelope fields are checked here, so the error names the card instead of a board index.
  const parsed = Card.safeParse(next);
  if (!parsed.success) throw new BoardError(`Card "${cardId}": ${issues(parsed.error)}`);
  board.cards[index] = parsed.data;
}

/** Several partial card updates in one write: one invalid patch writes nothing. */
export async function patchCards(id: string, patches: CardPatchOp[], opts?: WriteOptions) {
  return mutate(
    id,
    (current) => {
      const board = requireBoard(id, current);
      const at = now();
      for (const patch of patches) patchOne(board, id, patch, at);
      return board;
    },
    opts,
  );
}

export async function patchCard(id: string, cardId: string, patch: CardPatch, opts?: WriteOptions) {
  return patchCards(id, [{ ...patch, card: cardId }], opts);
}

export async function moveCards(id: string, order: string[], opts?: WriteOptions) {
  return mutate(id, (current) => {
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
  }, opts);
}

export async function removeCards(id: string, cardIds: string[], opts?: WriteOptions) {
  let removed: string[] = [];
  const board = await mutate(id, (current) => {
    const b = requireBoard(id, current);
    removed = b.cards.filter((c) => cardIds.includes(c.id)).map((c) => c.id);
    b.cards = b.cards.filter((c) => !cardIds.includes(c.id));
    return b;
  }, opts);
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
      const before = new Map((current?.cards ?? []).map((c) => [c.id, JSON.stringify(c)]));
      // The page redraws cards by updatedAt: a restored card that differs from the shown one needs a new one.
      for (const card of snapshot.cards) if (before.get(card.id) !== JSON.stringify(card)) card.updatedAt = at;
      return { ...snapshot, id };
    },
    opts,
    'restore',
  );
}

export interface DeleteOptions {
  /** Also forget every saved version: otherwise the last one stays restorable. */
  purge?: boolean;
}

/** Deletes the file without parsing it, so a board broken by a hand edit can still be removed. */
export async function deleteBoard(id: string, opts: DeleteOptions = {}): Promise<boolean> {
  checkId(id);
  return serialized(id, async () => {
    const existed = await access(fileOf(id)).then(
      () => true,
      () => false,
    );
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
        if (board) saveVersion(board, 'delete');
      } catch {
        // A broken file has no version to keep; it is still deleted.
      }
    }
    state.written.delete(id);
    if (existed) await rm(fileOf(id), { force: true });
    state.cache.set(id, null);
    emit(id, null);
    return existed;
  });
}

/** Stops the file watcher and forgets cached state (tests, clean shutdown). */
export async function disposeStore(): Promise<void> {
  state.watcher?.close();
  state.watcher = undefined;
  for (const timer of state.timers.values()) clearTimeout(timer);
  state.timers.clear();
  await Promise.allSettled(state.locks.values());
  state.emitter.removeAllListeners();
  state.cache.clear();
  state.written.clear();
  state.locks.clear();
  closeHistory();
}

// ---------- live updates ----------

export function subscribe(id: string, listener: Listener): () => void {
  watchSoon();
  state.emitter.on(id, listener);
  return () => state.emitter.off(id, listener);
}

export function subscribeList(listener: () => void): () => void {
  watchSoon();
  state.emitter.on(LIST_CHANNEL, listener);
  return () => state.emitter.off(LIST_CHANNEL, listener);
}

/**
 * Makes sure hand edits are noticed even when the first request only reads one board
 * (opening /b/<id> straight after a restart) and nothing has listed or written yet.
 */
function watchSoon() {
  if (state.watcher) return;
  ensureDir().catch((error: Error) => console.error('[board] data folder unavailable:', error.message));
}

/** Re-reads a board after a file event, inside the board's lock so it cannot race a write of ours. */
function reload(id: string) {
  return serialized(id, async () => {
    let raw: string | null;
    try {
      raw = await readRaw(id);
    } catch (error) {
      console.error(`[board] could not read ${id}.json:`, (error as Error).message);
      return;
    }
    // Inside the lock no write of ours is in flight, so a difference is a real outside change.
    if (raw !== null && raw === state.written.get(id)) return;
    if (raw === null && !state.cache.get(id)) return;
    try {
      const board = raw === null ? null : parseBoard(id, raw);
      const replaced = state.cache.get(id) ?? null;
      // The UI memoizes cards on updatedAt; a hand edit rarely touches it, so mark changed cards
      // (in memory only: rewriting the file would trigger the watcher again).
      const previous = new Map((replaced?.cards ?? []).map((c) => [c.id, c]));
      const at = now();
      for (const card of board?.cards ?? []) {
        const before = previous.get(card.id);
        if (before && before.updatedAt === card.updatedAt && JSON.stringify(before) !== JSON.stringify(card)) card.updatedAt = at;
      }
      if (replaced) {
        // A hand edit is a change like any other: the state it replaces goes to history, and a new
        // version (in memory, like updatedAt) makes an expectedVersion read before it fail.
        saveVersion(replaced, raw === null ? 'delete' : 'write');
        if (board) {
          board.version = Math.max(board.version, replaced.version) + 1;
          board.updatedAt = at;
        }
      }
      state.cache.set(id, board);
      if (raw === null) state.written.delete(id);
      else state.written.set(id, raw);
      emit(id, board);
    } catch (error) {
      console.error(`[board] ignored invalid edit of ${id}.json:`, (error as Error).message);
    }
  });
}

/** Picks up hand edits of the JSON files (and files added or removed by other tools). */
function startWatcher() {
  if (state.watcher) return;
  try {
    state.watcher = watch(DATA_DIR, (_event, filename) => {
      if (!filename || !filename.endsWith('.json')) return;
      const id = filename.slice(0, -'.json'.length);
      if (!Id.safeParse(id).success) return;
      clearTimeout(state.timers.get(id));
      // Editors and rename() fire several events per save; act on the last one.
      state.timers.set(
        id,
        setTimeout(() => {
          state.timers.delete(id);
          void reload(id);
        }, 120),
      );
    });
    // Without a listener an 'error' (the folder deleted or moved, EPERM on Windows) would crash the
    // server. Dropping the watcher lets the next read or write recreate the folder and watch again.
    state.watcher.on('error', (error) => {
      console.error('[board] file watcher stopped:', error.message);
      state.watcher?.close();
      state.watcher = undefined;
    });
    state.watcher.unref();
  } catch (error) {
    console.error('[board] file watcher unavailable:', (error as Error).message);
  }
}
