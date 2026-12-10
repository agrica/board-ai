import 'server-only';
import { EventEmitter } from 'node:events';
import { watch, type FSWatcher } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Board, Id, type BoardSummary, type BoardT, type CardInputT, type SectionT } from './schema';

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
  /** Last JSON we wrote per board, so the watcher can ignore our own writes. */
  written: Map<string, string>;
  locks: Map<string, Promise<unknown>>;
  emitter: EventEmitter;
  watcher?: FSWatcher;
}

// One store per process, kept across dev hot reloads.
const g = globalThis as typeof globalThis & { __boardStore?: StoreState };
const state: StoreState = (g.__boardStore ??= {
  cache: new Map(),
  written: new Map(),
  locks: new Map(),
  emitter: new EventEmitter().setMaxListeners(0),
});

export class BoardError extends Error {}

const fileOf = (id: string) => path.join(DATA_DIR, `${id}.json`);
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

async function readFromDisk(id: string): Promise<BoardT | null> {
  let raw: string;
  try {
    raw = await readFile(fileOf(id), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const parsed = Board.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new BoardError(`${fileOf(id)} is not a valid board: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

async function load(id: string): Promise<BoardT | null> {
  if (state.cache.has(id)) return state.cache.get(id) ?? null;
  const board = await readFromDisk(id);
  state.cache.set(id, board);
  return board;
}

function emit(id: string, board: BoardT | null) {
  state.emitter.emit(id, board);
  state.emitter.emit(LIST_CHANNEL, null);
}

async function persist(board: BoardT) {
  await ensureDir();
  const json = `${JSON.stringify(board, null, 2)}\n`;
  const tmp = `${fileOf(board.id)}.${process.pid}.tmp`;
  state.written.set(board.id, json);
  await writeFile(tmp, json, 'utf8');
  await rename(tmp, fileOf(board.id));
}

/** Runs one change on a board, serialized with every other change to it. */
async function mutate(id: string, change: (board: BoardT | null) => BoardT | null): Promise<BoardT | null> {
  checkId(id);
  const previous = state.locks.get(id) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(async () => {
    const current = await load(id);
    const next = change(current ? structuredClone(current) : null);
    if (next === null) {
      if (current) {
        state.written.delete(id);
        await rm(fileOf(id), { force: true });
      }
      state.cache.set(id, null);
      emit(id, null);
      return null;
    }
    next.version = (current?.version ?? 0) + 1;
    next.updatedAt = now();
    const check = Board.safeParse(next);
    if (!check.success) {
      // Nothing is written: the board keeps its previous state.
      throw new BoardError(`Change rejected, the board would be invalid: ${check.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
    await persist(next);
    state.cache.set(id, next);
    emit(id, next);
    return next;
  });
  state.locks.set(id, run);
  return run;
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
  }) as Promise<BoardT>;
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
  }) as Promise<BoardT>;
}

export type CardPatch = Partial<Omit<CardInputT, 'id' | 'content'>> & { content?: Record<string, unknown> };

export async function patchCard(id: string, cardId: string, patch: CardPatch) {
  return mutate(id, (current) => {
    const board = requireBoard(id, current);
    const index = board.cards.findIndex((c) => c.id === cardId);
    const card = board.cards[index];
    if (!card) throw new BoardError(`Card "${cardId}" is not on board "${id}". Cards: ${board.cards.map((c) => c.id).join(', ') || 'none'}.`);
    if (patch.section && !board.sections.some((s) => s.id === patch.section)) {
      throw new BoardError(`Unknown section "${patch.section}".`);
    }
    const { content, ...rest } = patch;
    const next = { ...card, ...rest, updatedAt: now() };
    if (content) {
      if (content.type !== undefined && content.type !== card.content.type) {
        throw new BoardError(`board_patch_card cannot change a card's type (${card.content.type} → ${String(content.type)}); use board_put_cards to replace it.`);
      }
      next.content = { ...card.content, ...content } as typeof card.content;
    }
    board.cards[index] = next;
    return board;
  }) as Promise<BoardT>;
}

export async function moveCards(id: string, order: string[]) {
  return mutate(id, (current) => {
    const board = requireBoard(id, current);
    const byId = new Map(board.cards.map((c) => [c.id, c]));
    const unknown = order.filter((cid) => !byId.has(cid));
    if (unknown.length) throw new BoardError(`Unknown cards: ${unknown.join(', ')}.`);
    const listed = order.map((cid) => byId.get(cid)!);
    const rest = board.cards.filter((c) => !order.includes(c.id));
    board.cards = [...listed, ...rest];
    return board;
  }) as Promise<BoardT>;
}

export async function removeCards(id: string, cardIds: string[]) {
  let removed: string[] = [];
  const board = (await mutate(id, (current) => {
    const b = requireBoard(id, current);
    removed = b.cards.filter((c) => cardIds.includes(c.id)).map((c) => c.id);
    b.cards = b.cards.filter((c) => !cardIds.includes(c.id));
    return b;
  })) as BoardT;
  return { board, removed, missing: cardIds.filter((c) => !removed.includes(c)) };
}

export async function clearBoard(id: string, keepSections: boolean) {
  return mutate(id, (current) => {
    const board = requireBoard(id, current);
    board.cards = [];
    if (!keepSections) board.sections = [];
    return board;
  }) as Promise<BoardT>;
}

export async function deleteBoard(id: string) {
  const existed = (await getBoard(id)) !== null;
  await mutate(id, () => null);
  return existed;
}

/** Stops the file watcher and forgets cached state (tests, clean shutdown). */
export async function disposeStore(): Promise<void> {
  state.watcher?.close();
  state.watcher = undefined;
  await Promise.allSettled(state.locks.values());
  state.emitter.removeAllListeners();
  state.cache.clear();
  state.written.clear();
  state.locks.clear();
}

// ---------- live updates ----------

export function subscribe(id: string, listener: Listener): () => void {
  state.emitter.on(id, listener);
  return () => state.emitter.off(id, listener);
}

export function subscribeList(listener: () => void): () => void {
  state.emitter.on(LIST_CHANNEL, listener);
  return () => state.emitter.off(LIST_CHANNEL, listener);
}

/** Picks up hand edits of the JSON files (and files added or removed by other tools). */
function startWatcher() {
  if (state.watcher) return;
  try {
    const timers = new Map<string, NodeJS.Timeout>();
    state.watcher = watch(DATA_DIR, (_event, filename) => {
      if (!filename || !filename.endsWith('.json')) return;
      const id = filename.slice(0, -'.json'.length);
      if (!Id.safeParse(id).success) return;
      clearTimeout(timers.get(id));
      timers.set(
        id,
        setTimeout(async () => {
          timers.delete(id);
          let raw: string | null = null;
          try {
            raw = await readFile(fileOf(id), 'utf8');
          } catch {
            raw = null;
          }
          if (raw !== null && raw === state.written.get(id)) return; // our own write
          try {
            const board = raw === null ? null : Board.parse(JSON.parse(raw));
            state.cache.set(id, board);
            if (raw !== null) state.written.set(id, raw);
            emit(id, board);
          } catch (error) {
            console.error(`[board] ignored invalid edit of ${filename}:`, (error as Error).message);
          }
        }, 120),
      );
    });
    state.watcher.unref();
  } catch (error) {
    console.error('[board] file watcher unavailable:', (error as Error).message);
  }
}
