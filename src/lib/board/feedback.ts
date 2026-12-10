import 'server-only';
import { EventEmitter } from 'node:events';
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { historyDatabase, historyExists } from './history';
import type { FeedbackT } from './schema';
import { workspaceKey } from './workspace';

/**
 * User feedback on cards (acknowledgements), kept outside the board: an ack is the user's reaction,
 * not board content, so it neither bumps the version nor lands in the history, and agents read it
 * with board_feedback. Stored in a table of the history database, so it shares its connection,
 * its WAL and its backups.
 */

/** Oldest acks go first past this many per board: a stuck page clicking in a loop cannot fill the disk. */
export const FEEDBACK_LIMIT = 1000;
const ALL = '*';

interface Statements {
  add: StatementSync;
  list: StatementSync;
  clear: StatementSync;
  remove: StatementSync;
  trim: StatementSync;
}

// The emitter survives dev hot reloads so open streams keep receiving changes made by a reloaded module.
const KEY = Symbol.for('board-ai.feedback');
const g = globalThis as typeof globalThis & { [KEY]?: { emitter: EventEmitter; db?: DatabaseSync; stmt?: Statements } };
const state = (g[KEY] ??= { emitter: new EventEmitter().setMaxListeners(0) });

/** Statements are bound to one connection: the history module reopens it when its file changes (tests). */
function statements(): Statements {
  const db = historyDatabase();
  if (state.db === db && state.stmt) return state.stmt;
  // item is '' for the whole card: SQLite treats NULLs as distinct in a primary key, which would let
  // the same ack be stored twice. The schema requires a non-empty item, so '' cannot collide.
  db.exec(`CREATE TABLE IF NOT EXISTS board_feedback (
    board TEXT NOT NULL,
    card TEXT NOT NULL,
    item TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (board, card, item, kind)
  )`);
  state.stmt = {
    // OR IGNORE keeps the first time: the page shows when the problem was acknowledged, not the last click.
    add: db.prepare('INSERT OR IGNORE INTO board_feedback (board, card, item, kind, at) VALUES (?, ?, ?, ?, ?)'),
    list: db.prepare('SELECT card, item, kind, at FROM board_feedback WHERE board = ? ORDER BY at, card, item'),
    clear: db.prepare('DELETE FROM board_feedback WHERE board = ?'),
    remove: db.prepare('DELETE FROM board_feedback WHERE board = ? AND card = ? AND item = ?'),
    trim: db.prepare(
      // Plain "?" only: node:sqlite on Node 22.13 fails numbered parameters (?1) with "column index out of range".
      'DELETE FROM board_feedback WHERE board = ? AND rowid IN (SELECT rowid FROM board_feedback WHERE board = ? ORDER BY at DESC LIMIT -1 OFFSET ?)',
    ),
  };
  state.db = db;
  return state.stmt;
}

/** The board's acks, oldest first. */
export function listFeedback(board: string): FeedbackT[] {
  return listByKey(workspaceKey(board));
}

/** Rows and channels use the workspace key ("<workspace>/<id>" in a workspace), like the history. */
function listByKey(key: string): FeedbackT[] {
  // Reading must not create the database: a board that is only looked at leaves no file behind.
  if (!historyExists()) return [];
  return statements()
    .list.all(key)
    .map((row) => ({
      card: String(row.card),
      ...(row.item ? { item: String(row.item) } : {}),
      kind: 'ack' as const,
      at: String(row.at),
    }));
}

function changed(key: string) {
  const list = listByKey(key);
  state.emitter.emit(key, list);
  state.emitter.emit(ALL, key, list);
}

/** Records an ack; returns false when the same ack was already there (nothing changes then). */
export function addFeedback(board: string, ack: { card: string; item?: string; kind: 'ack' }, at = new Date().toISOString()): boolean {
  const stmt = statements();
  const key = workspaceKey(board);
  const { changes } = stmt.add.run(key, ack.card, ack.item ?? '', ack.kind, at);
  if (!Number(changes)) return false;
  stmt.trim.run(key, key, FEEDBACK_LIMIT);
  changed(key);
  return true;
}

/** Forgets a board's acks (the board was deleted). */
export function clearFeedback(board: string): void {
  if (!historyExists()) return;
  const key = workspaceKey(board);
  if (Number(statements().clear.run(key).changes)) changed(key);
}

/**
 * Forgets some acks of a board: the problem they acknowledged is gone or changed (see staleAcks),
 * so a new problem on the same card is not shown as already known.
 */
export function removeFeedback(board: string, acks: readonly { card: string; item?: string }[]): void {
  if (!acks.length || !historyExists()) return;
  const stmt = statements();
  const key = workspaceKey(board);
  let removed = 0;
  for (const ack of acks) removed += Number(stmt.remove.run(key, ack.card, ack.item ?? '').changes);
  if (removed) changed(key);
}

/** Called with the full list after each change of the board's acks. */
export function subscribeFeedback(board: string, listener: (list: FeedbackT[]) => void): () => void {
  const key = workspaceKey(board);
  state.emitter.on(key, listener);
  return () => state.emitter.off(key, listener);
}

/** Every board's ack changes, for MCP resource notifications; a workspace board comes as "<workspace>/<id>". */
export function subscribeAllFeedback(listener: (board: string, list: FeedbackT[]) => void): () => void {
  state.emitter.on(ALL, listener);
  return () => state.emitter.off(ALL, listener);
}
