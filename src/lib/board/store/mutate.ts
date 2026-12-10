import 'server-only';
import { issues } from '@/lib/zod-issues';
import { diffBoards, type BoardPatch } from '../diff';
import type { HistoryEntry } from '../history';
import { Board, type BoardT } from '../schema';
import { aboveHistory, BoardError, checkId, emit, forgetStaleAcks, lastSavedVersion, now, saveVersion, serialized, state, VersionConflictError, writeBoardFile } from './io';
import { ensureDir, load } from './watch';

/** The single write path: every public write builds a Change and hands it to mutate(). */

export interface WriteOptions {
  /** Optimistic lock: the write fails if the board is no longer at this version (0 = does not exist). */
  expectedVersion?: number;
  /**
   * false skips saving the replaced version. For automated writers (sources ticking every few
   * seconds), which would otherwise push every agent version out of the bounded history.
   */
  history?: boolean;
  /**
   * Per card: write only if the card has not been updated after this ISO time (its updatedAt as last read).
   * Checked inside the board lock; one stale card fails the whole write with a CardConflictError.
   */
  ifUnchangedSince?: Record<string, string>;
  /** The writer's id. Changing or removing a card whose owner is someone else is refused unless force is set. */
  as?: string;
  /** Overrides the owner check of "as". */
  force?: boolean;
  /** Recorded in the history with the version this write replaces; defaults to "as". */
  author?: string;
  /** History reason for the replaced version (default "write"). */
  reason?: Exclude<HistoryEntry['reason'], 'delete'>;
}

/** A card changed after the time a writer last read it: callers retry on this class, like VersionConflictError. */
export class CardConflictError extends VersionConflictError {}
/** A write touching cards owned by someone else without force. */
export class OwnerError extends BoardError {}

const time = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

/** Cards whose updatedAt moved past the time the writer gave, named with their current updatedAt. */
function checkUnchanged(id: string, board: BoardT | null, since: Record<string, string> | undefined) {
  if (!since) return;
  const stale: string[] = [];
  for (const [cardId, at] of Object.entries(since)) {
    const card = board?.cards.find((c) => c.id === cardId);
    const limit = time(at);
    if (limit === null) throw new BoardError(`ifUnchangedSince for card "${cardId}" is not an ISO date-time ("${at}").`);
    if (!card) stale.push(`"${cardId}" (no longer on the board)`);
    else if ((time(card.updatedAt) ?? 0) > limit) stale.push(`"${cardId}" (updatedAt ${card.updatedAt})`);
  }
  if (stale.length) {
    throw new CardConflictError(
      `Board "${id}": cards changed since you read them: ${stale.join(', ')}. Nothing was written; read them again with board_get (cards: [...]) and redo the change.`,
    );
  }
}

/** The owner rule of "as": cards this write changes or removes must be the writer's own (or have no owner). */
function checkOwners(id: string, current: BoardT | null, patch: BoardPatch, opts: WriteOptions) {
  if (!current || opts.as === undefined || opts.force) return;
  const before = new Map(current.cards.map((c) => [c.id, c]));
  const refused = [...(patch.upsert ?? []).map((c) => c.id), ...(patch.remove ?? [])]
    .map((cardId) => before.get(cardId))
    .filter((card) => card?.owner !== undefined && card.owner !== opts.as)
    .map((card) => `"${card!.id}" (owner ${card!.owner})`);
  if (refused.length) {
    throw new OwnerError(
      `Board "${id}": as "${opts.as}" you cannot change cards owned by someone else: ${refused.join(', ')}. Nothing was written. Leave them to their owner, or pass force: true if the user asked you to take over.`,
    );
  }
}

/** What a write changed, for compact tool results. */
export interface WriteChanges {
  patch: BoardPatch;
  warnings: string[];
}

// Kept on globalThis like the store state: after a dev hot reload of this module alone, a tool
// module still holding the previous changesOf must see the changes of writes made by the new one.
const KEY = Symbol.for('board-ai.changes');
const g = globalThis as typeof globalThis & { [KEY]?: WeakMap<BoardT, WriteChanges> };
const changes = (g[KEY] ??= new WeakMap<BoardT, WriteChanges>());

/** The changes made by the write that returned `board` (undefined for a board that was not just written). */
export function changesOf(board: BoardT): WriteChanges | undefined {
  return changes.get(board);
}

export type Change = (board: BoardT | null, warn: (message: string) => void) => BoardT;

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

export function emptyBoard(id: string): BoardT {
  const at = now();
  return { id, title: id, columns: 12, sections: [], cards: [], createdAt: at, updatedAt: at, version: 0 };
}

export function requireBoard(id: string, board: BoardT | null): BoardT {
  if (!board) throw new BoardError(`Board "${id}" does not exist. Create it with board_configure, board_apply or board_put_cards.`);
  return board;
}

/** Applies one change to a board. A change the schema rejects writes nothing. */
export async function mutate(id: string, change: Change, opts: WriteOptions = {}, kind: 'change' | 'restore' = 'change'): Promise<BoardT> {
  checkId(id);
  // The replaced version is queued for the history inside the lock (that fixes its number and its
  // place in the board's save order) but compressed and stored outside it: the next write on the
  // board does not wait for it. The caller still does, so board_history lists it once this returns.
  let saving: Promise<void> | undefined;
  const written = await serialized(id, async () => {
    let current = await loadForWrite(id, kind);
    const version = current?.version ?? 0;
    if (opts.expectedVersion !== undefined && opts.expectedVersion !== version) {
      throw new VersionConflictError(`Board "${id}" changed (version ${version}, you expected ${opts.expectedVersion}); read it again with board_get.`);
    }
    checkUnchanged(id, current, opts.ifUnchangedSince);
    const warnings: string[] = [];
    const next = change(current ? structuredClone(current) : null, (message) => warnings.push(message));
    // History is keyed on (board, version): counting from the highest saved version keeps a board
    // created again after a delete, or a file replaced by an older copy, from overwriting saved rows.
    const saved = lastSavedVersion(id);
    if (current) current = aboveHistory(current, saved);
    const base = Math.max(current?.version ?? 0, saved);
    next.version = base + 1;
    next.updatedAt = now();
    const check = Board.safeParse(next);
    if (!check.success) throw new BoardError(`Change rejected, the board would be invalid: ${issues(check.error)}`);
    const patch = diffBoards(current ?? { ...emptyBoard(id), version: base }, check.data);
    checkOwners(id, current, patch, opts);
    const cached = state.cache.get(id);
    // A write that changes nothing (a hook resending the same cards) keeps the version and the
    // history: otherwise repeated no-op writes would push real versions out of it.
    if (current && cached && isEmpty(patch)) {
      changes.set(cached, { patch: { ...patch, version: cached.version }, warnings });
      return cached;
    }
    if (current && opts.history !== false) saving = saveVersion(current, opts.reason ?? 'write', opts.author ?? opts.as);
    // The parsed copy, not `next`: it carries the schema's view of the board, nothing more.
    await ensureDir();
    await writeBoardFile(check.data);
    state.cache.set(id, check.data);
    changes.set(check.data, { patch, warnings });
    forgetStaleAcks(id, current, check.data);
    emit(id, check.data, current && kind === 'change' && current.version === version ? patch : undefined);
    return check.data;
  });
  await saving;
  return written;
}
