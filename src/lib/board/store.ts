import 'server-only';
import { EventEmitter } from 'node:events';
import { watch, type FSWatcher } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Board, CardContent, Id, type BoardSummary, type BoardT, type CardInputT, type CardT, type SectionT } from './schema';

/**
 * Local, file-backed board store.
 *
 * Each board is one JSON file in BOARD_DATA_DIR (default ./data/boards), so the
 * data never leaves the machine and can be read, diffed or edited by hand: a
 * hand edit is picked up by the watcher and pushed live like any other change.
 * Writes are serialized per board and atomic (temp file + rename).
 */

// Runtime data, not a build input: keep Turbopack from tracing the project through this path.
export const DATA_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.BOARD_DATA_DIR ?? path.join(process.cwd(), 'data', 'boards'));
const LIST_CHANNEL = '*';

type Listener = (board: BoardT | null) => void;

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

const fileOf = (id: string) => path.join(DATA_DIR, `${id}.json`);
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
  state.cache.set(id, board);
  return board;
}

function emit(id: string, board: BoardT | null) {
  state.emitter.emit(id, board);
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

/** Applies one change to a board. A change the schema rejects writes nothing. */
async function mutate(id: string, change: (board: BoardT | null) => BoardT): Promise<BoardT> {
  checkId(id);
  return serialized(id, async () => {
    const current = await load(id);
    const next = change(current ? structuredClone(current) : null);
    next.version = (current?.version ?? 0) + 1;
    next.updatedAt = now();
    const check = Board.safeParse(next);
    if (!check.success) throw new BoardError(`Change rejected, the board would be invalid: ${issues(check.error)}`);
    // The parsed copy, not `next`: it carries the schema's view of the board, nothing more.
    await persist(check.data);
    state.cache.set(id, check.data);
    emit(id, check.data);
    return check.data;
  });
}

function emptyBoard(id: string): BoardT {
  const at = now();
  return { id, title: id, columns: 12, sections: [], cards: [], createdAt: at, updatedAt: at, version: 0 };
}

function requireBoard(id: string, board: BoardT | null): BoardT {
  if (!board) throw new BoardError(`Board "${id}" does not exist. Create it with board_configure or board_put_cards.`);
  return board;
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

export async function configureBoard(id: string, config: BoardConfig) {
  return mutate(id, (current) => {
    const board = current ?? emptyBoard(id);
    if (config.title !== undefined) board.title = config.title;
    if (config.subtitle === null) delete board.subtitle;
    else if (config.subtitle !== undefined) board.subtitle = config.subtitle;
    if (config.columns !== undefined) board.columns = config.columns;
    if (config.sections !== undefined) {
      board.sections = config.sections;
      const known = new Set(config.sections.map((s) => s.id));
      // Cards whose section disappeared move to the top group instead of vanishing.
      for (const card of board.cards) if (card.section && !known.has(card.section)) delete card.section;
    }
    return board;
  });
}

export async function putCards(id: string, cards: CardInputT[]) {
  return mutate(id, (current) => {
    const board = current ?? emptyBoard(id);
    const known = new Set(board.sections.map((s) => s.id));
    const at = now();
    for (const input of cards) {
      if (input.section && !known.has(input.section)) {
        throw new BoardError(`Card "${input.id}": unknown section "${input.section}". Declare it first with board_configure (known: ${[...known].join(', ') || 'none'}).`);
      }
      const card = { ...input, updatedAt: at };
      const index = board.cards.findIndex((c) => c.id === input.id);
      if (index >= 0) board.cards[index] = card;
      else board.cards.push(card);
    }
    return board;
  });
}

type Clearable = 'subtitle' | 'section' | 'tone' | 'source';
/** null on an optional field (or on a content key) removes it: JSON has no undefined. */
export type CardPatch = Partial<Pick<CardInputT, 'title' | 'span' | 'size'>> & {
  [K in Clearable]?: CardInputT[K] | null;
} & { content?: Record<string, unknown> };

/** Merges a content patch and checks it against the card's own type, naming the card and the bad fields. */
function patchContent(card: CardT, patch: Record<string, unknown>): CardT['content'] {
  if (patch.type !== undefined && patch.type !== card.content.type) {
    throw new BoardError(`board_patch_card cannot change a card's type (${card.content.type} → ${String(patch.type)}); use board_put_cards to replace it.`);
  }
  const merged: Record<string, unknown> = { ...card.content };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  const parsed = CardContent.safeParse(merged);
  if (!parsed.success) throw new BoardError(`Card "${card.id}" (${card.content.type}): ${issues(parsed.error)}`);
  return parsed.data;
}

export async function patchCard(id: string, cardId: string, patch: CardPatch) {
  return mutate(id, (current) => {
    const board = requireBoard(id, current);
    const index = board.cards.findIndex((c) => c.id === cardId);
    const card = board.cards[index];
    if (!card) throw new BoardError(`Card "${cardId}" is not on board "${id}". Cards: ${board.cards.map((c) => c.id).join(', ') || 'none'}.`);
    if (patch.section && !board.sections.some((s) => s.id === patch.section)) {
      throw new BoardError(`Unknown section "${patch.section}". Known: ${board.sections.map((s) => s.id).join(', ') || 'none'}.`);
    }
    const { content, ...fields } = patch;
    const next: Record<string, unknown> = { ...card, updatedAt: now() };
    for (const [key, value] of Object.entries(fields)) {
      if (value === null) delete next[key];
      else if (value !== undefined) next[key] = value;
    }
    if (content) next.content = patchContent(card, content);
    board.cards[index] = next as CardT;
    return board;
  });
}

export async function moveCards(id: string, order: string[]) {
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
  });
}

export async function removeCards(id: string, cardIds: string[]) {
  let removed: string[] = [];
  const board = await mutate(id, (current) => {
    const b = requireBoard(id, current);
    removed = b.cards.filter((c) => cardIds.includes(c.id)).map((c) => c.id);
    b.cards = b.cards.filter((c) => !cardIds.includes(c.id));
    return b;
  });
  return { board, removed, missing: cardIds.filter((c) => !removed.includes(c)) };
}

export async function clearBoard(id: string, keepSections: boolean) {
  return mutate(id, (current) => {
    const board = requireBoard(id, current);
    board.cards = [];
    if (!keepSections) board.sections = [];
    return board;
  });
}

/** Deletes the file without parsing it, so a board broken by a hand edit can still be removed. */
export async function deleteBoard(id: string): Promise<boolean> {
  checkId(id);
  return serialized(id, async () => {
    const existed = await access(fileOf(id)).then(
      () => true,
      () => false,
    );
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
      // The UI memoizes cards on updatedAt; a hand edit rarely touches it, so mark changed cards
      // (in memory only: rewriting the file would trigger the watcher again).
      const previous = new Map((state.cache.get(id)?.cards ?? []).map((c) => [c.id, c]));
      const at = now();
      for (const card of board?.cards ?? []) {
        const before = previous.get(card.id);
        if (before && before.updatedAt === card.updatedAt && JSON.stringify(before) !== JSON.stringify(card)) card.updatedAt = at;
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
