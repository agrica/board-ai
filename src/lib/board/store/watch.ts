import 'server-only';
import { watch } from 'node:fs';
import { cardsEqual } from '../equal';
import { Id, type BoardT } from '../schema';
import { currentWorkspace, inWorkspace } from '../workspace';
import {
  aboveHistory,
  ANY_CHANNEL,
  currentState,
  dataDir,
  emit,
  forgetStaleAcks,
  lastSavedVersion,
  LIST_CHANNEL,
  makeDataDir,
  now,
  parseBoard,
  readRaw,
  savedVersionIfAny,
  saveVersion,
  serialized,
  state,
  type Listener,
} from './io';

/**
 * Live side of the store: the cache read path, the watcher that picks up hand edits of the JSON
 * files, and subscriptions. A hand edit is picked up and pushed live like any other change.
 */

export async function ensureDir() {
  await makeDataDir();
  startWatcher();
}

/**
 * Makes sure hand edits are noticed even when the first request only reads one board
 * (opening /b/<id> straight after a restart) and nothing has listed or written yet.
 */
export function watchSoon() {
  if (state.watcher) return;
  ensureDir().catch((error: Error) => console.error('[board] data folder unavailable:', error.message));
}

export async function load(id: string): Promise<BoardT | null> {
  if (state.cache.has(id)) return state.cache.get(id) ?? null;
  watchSoon();
  const raw = await readRaw(id);
  // A file can hold a version history already names with other content: a hand edit is numbered
  // in memory only (see reload), so after a restart the file still carries the number it had before
  // the edit, which is now a saved row. Raising it above the highest saved version keeps an
  // expectedVersion read before the edit failing and history keys unique. In memory only, like
  // reload: rewriting the file from a read would race writes and wake the watcher; the raise is
  // recomputed from history on every load, and the next write persists it.
  const parsed = raw === null ? null : parseBoard(id, raw);
  const board = parsed && aboveHistory(parsed, savedVersionIfAny(id));
  // Reads run outside the board lock: a write may have cached a newer version while this file
  // read was pending, and putting the older content back would make the next write build on it.
  if (!state.cache.has(id)) state.cache.set(id, board);
  return state.cache.get(id) ?? null;
}

// Each subscription binds the emitter of the workspace it was made in: `state` resolves the
// workspace on every access, and unsubscribing often runs outside it (an aborted request's
// listener, a stream's cancel), where it would otherwise remove nothing and leak the listener.
export function subscribe(id: string, listener: Listener): () => void {
  watchSoon();
  const { emitter } = currentState();
  emitter.on(id, listener);
  return () => emitter.off(id, listener);
}

export function subscribeList(listener: () => void): () => void {
  watchSoon();
  const { emitter } = currentState();
  emitter.on(LIST_CHANNEL, listener);
  return () => emitter.off(LIST_CHANNEL, listener);
}

/** Listeners of a channel in the current workspace (tests check that unsubscribing removes them). */
export const listenerCount = (channel: string): number => currentState().emitter.listenerCount(channel);

/** Every change of every board (writes, hand edits, deletes), with the board id and its new state. */
export function subscribeAll(listener: (id: string, board: BoardT | null) => void): () => void {
  watchSoon();
  const { emitter } = currentState();
  emitter.on(ANY_CHANNEL, listener);
  return () => emitter.off(ANY_CHANNEL, listener);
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
      const parsed = raw === null ? null : parseBoard(id, raw);
      // A file put back by hand (after a delete, or with an older version) is numbered above history, as in load().
      const board = parsed && aboveHistory(parsed, savedVersionIfAny(id));
      const replaced = state.cache.get(id) ?? null;
      // The UI memoizes cards on updatedAt; a hand edit rarely touches it, so mark changed cards
      // (in memory only: rewriting the file would trigger the watcher again).
      const previous = new Map((replaced?.cards ?? []).map((c) => [c.id, c]));
      const at = now();
      for (const card of board?.cards ?? []) {
        const before = previous.get(card.id);
        if (before && before.updatedAt === card.updatedAt && !cardsEqual(before, card)) card.updatedAt = at;
      }
      if (replaced) {
        // A hand edit is a change like any other: the state it replaces goes to history, and a new
        // version (in memory, like updatedAt) makes an expectedVersion read before it fail.
        // History is keyed on (board, version), as in mutate(): a cached version at or below the
        // highest saved one (a file put back from an older copy) is saved above it, never over a real row.
        const kept = aboveHistory(replaced, lastSavedVersion(id));
        saveVersion(kept, raw === null ? 'delete' : 'write');
        if (board) {
          board.version = Math.max(board.version, kept.version) + 1;
          board.updatedAt = at;
        }
      }
      forgetStaleAcks(id, replaced, board);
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
  // The watcher belongs to the workspace that started it: its callbacks run in that workspace
  // whatever context fs.watch calls them in, so reloads find the right folder, cache and listeners.
  const own = currentState();
  const workspace = currentWorkspace();
  if (own.watcher) return;
  try {
    const watcher = watch(dataDir(), (_event, filename) => inWorkspace(workspace, () => {
      // An event queued before this watcher was closed (its workspace moved to another folder) is
      // dropped: handling it would look the old folder up again.
      if (own.watcher !== watcher) return;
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
    }));
    own.watcher = watcher;
    // Without a listener an 'error' (the folder deleted or moved, EPERM on Windows) would crash the
    // server. Dropping the watcher lets the next read or write recreate the folder and watch again.
    own.watcher.on('error', (error) => {
      console.error('[board] file watcher stopped:', error.message);
      own.watcher?.close();
      own.watcher = undefined;
    });
    own.watcher.unref();
  } catch (error) {
    console.error('[board] file watcher unavailable:', (error as Error).message);
  }
}
