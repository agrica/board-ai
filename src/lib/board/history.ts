import 'server-only';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { BoardT } from './schema';

/**
 * Previous versions of each board, kept in a local SQLite file so a bad write can be undone.
 *
 * The file sits next to the boards folder, never inside it: the store watches that folder and
 * would take every history write for a hand edit.
 */

export const HISTORY_LIMIT = 100;

export interface HistoryEntry {
  version: number;
  savedAt: string;
  /** "write" for a version replaced by a change, "delete" for the last version of a deleted board. */
  reason: 'write' | 'delete';
  title: string;
  cardCount: number;
}

interface HistoryState {
  db: DatabaseSync;
  file: string;
  insert: StatementSync;
  trim: StatementSync;
  list: StatementSync;
  get: StatementSync;
  latest: StatementSync;
  purge: StatementSync;
}

// Kept across dev hot reloads so a reload does not leave a second connection open.
const KEY = Symbol.for('board-ai.history');
const g = globalThis as typeof globalThis & { [KEY]?: HistoryState };

/**
 * BOARD_HISTORY_DB, or ./data/history.sqlite from the working directory. Not derived from
 * BOARD_DATA_DIR: that folder's parent may be shared (/tmp), where others could read or plant it.
 */
export function historyFile(env: Record<string, string | undefined> = process.env, cwd = process.cwd()): string {
  return path.resolve(/*turbopackIgnore: true*/ env.BOARD_HISTORY_DB || path.join(/*turbopackIgnore: true*/ cwd, 'data', 'history.sqlite'));
}

/** Opens the database on first use, so a board that is only read never creates the file. */
function open(): HistoryState {
  const file = historyFile();
  if (g[KEY]?.file === file) return g[KEY];
  closeHistory();
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    // WAL lets the dev server and a test or script read while another process writes.
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;');
    db.exec(`CREATE TABLE IF NOT EXISTS board_history (
      board TEXT NOT NULL,
      version INTEGER NOT NULL,
      saved_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      title TEXT NOT NULL,
      card_count INTEGER NOT NULL,
      json TEXT NOT NULL,
      PRIMARY KEY (board, version)
    ) WITHOUT ROWID`);
    g[KEY] = {
      db,
      file,
      insert: db.prepare(
        'INSERT OR REPLACE INTO board_history (board, version, saved_at, reason, title, card_count, json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ),
      trim: db.prepare(
        'DELETE FROM board_history WHERE board = ? AND version NOT IN (SELECT version FROM board_history WHERE board = ? ORDER BY version DESC LIMIT ?)',
      ),
      list: db.prepare('SELECT version, saved_at, reason, title, card_count FROM board_history WHERE board = ? ORDER BY version DESC LIMIT ?'),
      get: db.prepare('SELECT json FROM board_history WHERE board = ? AND version = ?'),
      latest: db.prepare('SELECT MAX(version) AS version FROM board_history WHERE board = ?'),
      purge: db.prepare('DELETE FROM board_history WHERE board = ?'),
    };
  } catch (error) {
    db.close();
    throw error;
  }
  return g[KEY];
}

/** Saves a version that is about to be replaced or deleted, keeping the last HISTORY_LIMIT per board. */
export function recordVersion(board: BoardT, reason: HistoryEntry['reason']): void {
  const h = open();
  h.insert.run(board.id, board.version, new Date().toISOString(), reason, board.title, board.cards.length, JSON.stringify(board));
  h.trim.run(board.id, board.id, HISTORY_LIMIT);
}

/** Newest first, at most `limit` entries. */
export function listVersions(id: string, limit = HISTORY_LIMIT): HistoryEntry[] {
  return open()
    .list.all(id, limit)
    .map((row) => ({
      version: Number(row.version),
      savedAt: String(row.saved_at),
      reason: row.reason === 'delete' ? 'delete' : 'write',
      title: String(row.title),
      cardCount: Number(row.card_count),
    }));
}

/** The saved JSON of one version, unparsed: the store validates it before restoring. */
export function readVersion(id: string, version: number): string | null {
  const row = open().get.get(id, version);
  return row ? String(row.json) : null;
}

/** Highest saved version, so a board created again after a delete keeps counting up. */
export function latestVersion(id: string): number {
  const row = open().latest.get(id);
  return row?.version == null ? 0 : Number(row.version);
}

/**
 * Forgets every saved version of a board, for content that must not be kept (a pasted secret).
 * The checkpoint also empties the WAL file, which would otherwise still hold the deleted rows.
 */
export function purgeVersions(id: string): number {
  const h = open();
  const { changes } = h.purge.run(id);
  h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  return Number(changes);
}

export function closeHistory(): void {
  const h = g[KEY];
  g[KEY] = undefined;
  // Not DatabaseSync.isOpen: it only exists from Node 22.15, and engines allows 22.13.
  try {
    h?.db.close();
  } catch {
    // already closed
  }
}
