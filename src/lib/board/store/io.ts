import 'server-only';
import { EventEmitter } from 'node:events';
import type { FSWatcher } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { issues } from '@/lib/zod-issues';
import type { BoardPatch } from '../diff';
import { staleAcks } from '../acks';
import { listFeedback, removeFeedback } from '../feedback';
import { historyExists, latestVersion, queueVersion, type HistoryEntry } from '../history';
import { Board, Id, type BoardT } from '../schema';
import { currentWorkspace } from '../workspace';

/**
 * Shared state and file I/O of the board store: one JSON file per board in BOARD_DATA_DIR
 * (default ./data/boards), written atomically (temp file + rename), writes serialized per board.
 */

// Runtime data, not a build input: keep Turbopack from tracing the project through this path.
export const DATA_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.BOARD_DATA_DIR ?? path.join(/*turbopackIgnore: true*/ process.cwd(), 'data', 'boards'));
export const LIST_CHANNEL = '*';
/** Every board change, with its id: for listeners that follow all boards (MCP resource notifications). */
export const ANY_CHANNEL = '**';

/** patch is absent for hand edits, deletes and restores: a full snapshot is simpler there. */
export type Listener = (board: BoardT | null, patch?: BoardPatch) => void;

export interface StoreState {
  cache: Map<string, BoardT | null>;
  /** Last JSON seen per board (our writes and hand edits already pushed), so repeated watcher events for it are ignored. */
  written: Map<string, string>;
  locks: Map<string, Promise<unknown>>;
  emitter: EventEmitter;
  watcher?: FSWatcher;
  /** Pending debounced reloads, cleared on dispose so none fires after the data folder is gone. */
  timers: Map<string, NodeJS.Timeout>;
  /** Folder this state caches and watches (workspaces only): a workspace pointed elsewhere gets a fresh state. */
  dir?: string;
}

const newState = (): StoreState => ({
  cache: new Map(),
  written: new Map(),
  locks: new Map(),
  emitter: new EventEmitter().setMaxListeners(0),
  timers: new Map(),
});

// One store per process, kept across dev hot reloads and shared by every store module: each of
// them reads it from globalThis, so a module reloaded on its own still sees the same cache and locks.
// The default workspace's state is the one this object always was; each declared workspace gets
// its own (cache, locks, emitter, watcher) in .workspaces, created on first use.
const g = globalThis as typeof globalThis & { __boardStore?: StoreState & { workspaces?: Map<string, StoreState> } };
const defaultState: StoreState & { workspaces?: Map<string, StoreState> } = (g.__boardStore ??= newState());
defaultState.timers ??= new Map(); // a state object kept from before this field existed (dev hot reload)
const workspaceStates = (defaultState.workspaces ??= new Map());

/** The state of the current request's workspace (see ../workspace.ts). */
export function currentState(): StoreState {
  const workspace = currentWorkspace();
  if (!workspace) return defaultState;
  let own = workspaceStates.get(workspace.name);
  if (own?.dir !== workspace.dataDir) {
    // workspaces.json is re-read while the server runs: a workspace moved to another folder must not
    // serve boards cached from the old one, write them into the new one, or keep reloading old files.
    // The emitter carries over, so open pages and subscriptions follow the workspace to its new folder.
    if (own) retire(own);
    workspaceStates.set(workspace.name, (own = { ...newState(), dir: workspace.dataDir, ...(own && { emitter: own.emitter }) }));
  }
  return own;
}

/** Stops a state's watcher and timers and forgets its cache. */
function retire(old: StoreState) {
  old.watcher?.close();
  old.watcher = undefined;
  for (const timer of old.timers.values()) clearTimeout(timer);
  old.timers.clear();
  old.cache.clear();
  old.written.clear();
}

/** Every state, default first, for disposeStore. */
export const allStates = (): StoreState[] => [defaultState, ...workspaceStates.values()];

/**
 * The store modules read and write `state.x` as they always did; this view resolves each access
 * against the current workspace, so they need no workspace parameter.
 */
export const state: StoreState = new Proxy({} as StoreState, {
  get: (_target, key) => Reflect.get(currentState(), key),
  set: (_target, key, value) => Reflect.set(currentState(), key, value),
});

/** Board folder of the current workspace: DATA_DIR by default. */
export const dataDir = (): string => currentWorkspace()?.dataDir ?? DATA_DIR;

export class BoardError extends Error {}
/** A write whose expectedVersion no longer matches: callers retry on this class, not on the message. */
export class VersionConflictError extends BoardError {}

// Same reason as DATA_DIR: without it the instrumentation trace (sources runner) ships ./data and other JSON files.
export const fileOf = (id: string) => path.join(/*turbopackIgnore: true*/ dataDir(), `${id}.json`);
export const now = () => new Date().toISOString();

export function checkId(id: string): string {
  const parsed = Id.safeParse(id);
  if (!parsed.success) throw new BoardError(`Invalid id "${id}": ${parsed.error.issues[0]?.message ?? 'bad format'}`);
  return parsed.data;
}

/**
 * Parses a board file. Messages name the board, not the absolute path: they reach the model
 * and the browser, and the path would expose the local folder layout (user name included).
 */
export function parseBoard(id: string, raw: string): BoardT {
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

export async function readRaw(id: string): Promise<string | null> {
  try {
    return await readFile(fileOf(id), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function emit(id: string, board: BoardT | null, patch?: BoardPatch) {
  // No trailing undefined argument: listeners without a patch see the same call as before patches existed.
  if (patch) state.emitter.emit(id, board, patch);
  else state.emitter.emit(id, board);
  state.emitter.emit(LIST_CHANNEL, null);
  state.emitter.emit(ANY_CHANNEL, id, board);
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

export async function makeDataDir() {
  await mkdir(dataDir(), { recursive: true });
}

/** Writes the board file atomically; the caller makes sure the folder exists (and is watched). */
export async function writeBoardFile(board: BoardT) {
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
export function serialized<T>(id: string, task: () => Promise<T>): Promise<T> {
  const run = (state.locks.get(id) ?? Promise.resolve()).catch(() => {}).then(task);
  state.locks.set(id, run);
  return run;
}

/**
 * The one rule of history keys: history is keyed on (board, version) and a saved row is replaced
 * by a later save of the same key, so a version written to history (or handed out as a board's
 * current version) must be above the highest saved one. A board at or below it (a file put back
 * from an older copy, a hand edit numbered in memory only and then reread after a restart, a board
 * created again after a delete) is renumbered just above it. Returns the board itself when it is
 * already above. `saved` defaults to the history's highest version (0 when history is unavailable).
 */
export function aboveHistory<T extends BoardT>(board: T, saved = lastSavedVersion(board.id)): T {
  return board.version <= saved ? { ...board, version: saved + 1 } : board;
}

/**
 * Like lastSavedVersion, for read paths: a missing history file means nothing was saved, and a
 * plain read must not create it.
 */
export function savedVersionIfAny(id: string): number {
  try {
    return historyExists() ? lastSavedVersion(id) : 0;
  } catch {
    return 0;
  }
}

/**
 * History is a safety net: failing to record a version must not block the write itself.
 * The version saved is raised above the highest saved one (aboveHistory), so a save never replaces
 * a real row; callers that number the next version from it should raise it themselves first.
 *
 * The version is captured and numbered now (call it inside the board lock), then compressed and
 * stored in the background, in order per board: the returned promise, which never rejects, settles
 * once it is stored. Callers that hand a result back await it after releasing the lock, so the
 * version is in the history when the write returns; history reads see it even before.
 */
export function saveVersion(board: BoardT, reason: HistoryEntry['reason'], author?: string): Promise<void> {
  const failed = (error: unknown) => console.error(`[board] could not save history of ${board.id}:`, (error as Error).message);
  try {
    return queueVersion(aboveHistory(board), reason, author).catch(failed);
  } catch (error) {
    failed(error);
    return Promise.resolve();
  }
}

/** Drops the acks a change made stale. Like history, acks are an extra: a failure must not fail the write. */
export function forgetStaleAcks(id: string, before: BoardT | null, after: BoardT | null) {
  if (!before) return;
  try {
    removeFeedback(id, staleAcks(before, after, listFeedback(id)));
  } catch (error) {
    console.error(`[board] could not update the acks of ${id}:`, (error as Error).message);
  }
}

export function lastSavedVersion(id: string): number {
  try {
    return latestVersion(id);
  } catch (error) {
    console.error(`[board] could not read history of ${id}:`, (error as Error).message);
    return 0;
  }
}
