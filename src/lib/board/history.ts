import 'server-only';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import type { BoardT } from './schema';
import { workspaceKey } from './workspace';

/**
 * Previous versions of each board, kept in a local SQLite file so a bad write can be undone.
 *
 * The file sits next to the boards folder, never inside it: the store watches that folder and
 * would take every history write for a hand edit.
 *
 * Board JSON compresses about tenfold, so versions are stored brotli-compressed (codec "br");
 * rows written by older versions of this module stay readable (codec "text") until the
 * migration on open rewrites them. Disk use is bounded three ways: HISTORY_LIMIT versions per
 * board, BOARD_HISTORY_MAX_MB for the whole file (oldest versions go first), and every version
 * of a deleted board is forgotten DELETED_RETENTION_DAYS after its delete.
 */

export const HISTORY_LIMIT = 100;
export const DEFAULT_MAX_MB = 200;
export const DELETED_RETENTION_DAYS = 30;
/** Housekeeping (retention, size recount, WAL checkpoint, freeing pages) runs every N saved versions. */
export const MAINTENANCE_EVERY = 64;

export interface HistoryEntry {
  version: number;
  savedAt: string;
  /**
   * Why this version was replaced: "write" by a change (tool, hand edit, restore), "user" by the user acting on the
   * page (a prompt answered), "delete" for the last version of a deleted board.
   */
  reason: 'write' | 'user' | 'delete';
  title: string;
  cardCount: number;
  /** Bytes the version takes in the database (compressed). */
  bytes: number;
  /** Size of the version's JSON before compression. */
  rawBytes: number;
  /**
   * Who made the write that replaced this version (like reason and savedAt, it describes the replacing change),
   * when the writer said so: an agent's "as", "user", "sources", "cli".
   */
  author?: string;
}

export interface HistoryStats {
  versions: number;
  bytes: number;
  maxBytes: number;
}

// Bumped whenever the statements or the state shape change: a dev hot reload then reopens the
// connection instead of reusing one prepared by the previous module version.
const REVISION = 3;

interface HistoryState {
  revision: number;
  db: DatabaseSync;
  file: string;
  maxBytes: number;
  /** Approximate total of the bytes column: recounted on open and at each maintenance run. */
  total: number;
  /** Highest saved version per board, so every write does not need a MAX() query. */
  latest: Map<string, number>;
  writes: number;
  stmt: {
    insert: StatementSync;
    sizeOf: StatementSync;
    trim: StatementSync;
    evict: StatementSync;
    list: StatementSync;
    get: StatementSync;
    latest: StatementSync;
    purge: StatementSync;
    expire: StatementSync;
    total: StatementSync;
  };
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

/** BOARD_HISTORY_MAX_MB in bytes; anything that is not a positive number falls back to the default. */
export function maxHistoryBytes(env: Record<string, string | undefined> = process.env): number {
  const mb = Number(env.BOARD_HISTORY_MAX_MB);
  return Math.round((Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_MAX_MB) * 1024 * 1024);
}

// Quality 5: close to the best ratio on JSON at a fraction of quality 11's CPU cost, which
// matters because a version is compressed on every write.
export function compress(json: string): Uint8Array {
  const input = Buffer.from(json, 'utf8');
  return brotliCompressSync(input, {
    params: {
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_QUALITY]: 5,
      [constants.BROTLI_PARAM_SIZE_HINT]: input.length,
    },
  });
}

function decode(codec: unknown, data: unknown): string {
  if (codec === 'br' && data instanceof Uint8Array) return brotliDecompressSync(data).toString('utf8');
  return data instanceof Uint8Array ? Buffer.from(data).toString('utf8') : String(data);
}

const TABLE = `(
  board TEXT NOT NULL,
  version INTEGER NOT NULL,
  saved_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  title TEXT NOT NULL,
  card_count INTEGER NOT NULL,
  codec TEXT NOT NULL,
  data BLOB NOT NULL,
  bytes INTEGER NOT NULL,
  raw_bytes INTEGER NOT NULL,
  author TEXT,
  PRIMARY KEY (board, version)
)`;

/**
 * Moves a table from the first layout (json TEXT, WITHOUT ROWID) to the current one: compressed
 * data, sizes, author. A plain rowid table, since SQLite advises against WITHOUT ROWID for rows
 * this large. A row that cannot be compressed is copied as it is, with codec "text".
 */
function migrate(db: DatabaseSync): boolean {
  const columns = db.prepare("SELECT name FROM pragma_table_info('board_history')").all().map((row) => String(row.name));
  if (!columns.length) {
    db.exec(`CREATE TABLE board_history ${TABLE}`);
    return false;
  }
  if (columns.includes('codec')) return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE board_history_next ${TABLE}`);
    const insert = db.prepare(
      'INSERT OR REPLACE INTO board_history_next (board, version, saved_at, reason, title, card_count, codec, data, bytes, raw_bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const row of db.prepare('SELECT board, version, saved_at, reason, title, card_count, json FROM board_history').iterate()) {
      const keep = [row.board, row.version, row.saved_at, row.reason, row.title, row.card_count] as SQLInputValue[];
      if (typeof row.json === 'string') {
        const data = compress(row.json);
        insert.run(...keep, 'br', data, data.length, Buffer.byteLength(row.json));
      } else {
        const data = row.json instanceof Uint8Array ? row.json : Buffer.from(String(row.json));
        insert.run(...keep, 'text', data, data.length, data.length);
      }
    }
    db.exec('DROP TABLE board_history; ALTER TABLE board_history_next RENAME TO board_history; COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return true;
}

/** Opens the database on first use, so a board that is only read never creates the file. */
function open(): HistoryState {
  const file = historyFile();
  const current = g[KEY];
  if (current?.file === file && current.revision === REVISION) return current;
  closeHistory();
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    // Must come first: auto_vacuum only takes effect on a new file (or after VACUUM). Incremental
    // lets maintenance hand freed pages back to the disk without rewriting the whole file.
    db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    // WAL lets the dev server and a test or script read while another process writes.
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 2000;');
    const migrated = migrate(db);
    db.exec('CREATE INDEX IF NOT EXISTS board_history_saved_at ON board_history (saved_at)');
    if (migrated || Number(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum) !== 2) {
      // Once per file: applies auto_vacuum to a file created before it and drops the old table's pages.
      try {
        db.exec('VACUUM');
      } catch (error) {
        console.error('[board] history VACUUM postponed:', (error as Error).message);
      }
    }
    const stmt = {
      insert: db.prepare(
        'INSERT OR REPLACE INTO board_history (board, version, saved_at, reason, title, card_count, codec, data, bytes, raw_bytes, author) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ),
      sizeOf: db.prepare('SELECT bytes FROM board_history WHERE board = ? AND version = ?'),
      // A range delete on the primary key: no NOT IN over the board's whole history. Plain "?" only:
      // node:sqlite on Node 22.13 fails numbered parameters (?1) with "column index out of range".
      trim: db.prepare(
        'DELETE FROM board_history WHERE board = ? AND version <= (SELECT version FROM board_history WHERE board = ? ORDER BY version DESC LIMIT 1 OFFSET ?) RETURNING bytes',
      ),
      evict: db.prepare(
        'DELETE FROM board_history WHERE rowid IN (SELECT rowid FROM board_history WHERE NOT (board = ? AND version = ?) ORDER BY saved_at LIMIT 1) RETURNING bytes',
      ),
      list: db.prepare(
        'SELECT version, saved_at, reason, title, card_count, bytes, raw_bytes, author FROM board_history WHERE board = ? ORDER BY version DESC LIMIT ?',
      ),
      get: db.prepare('SELECT codec, data FROM board_history WHERE board = ? AND version = ?'),
      latest: db.prepare('SELECT MAX(version) AS version FROM board_history WHERE board = ?'),
      purge: db.prepare('DELETE FROM board_history WHERE board = ?'),
      // Whole boards: a deleted board's newest row is its 'delete' snapshot, and once that is old
      // enough every version of it goes. Expiring only that row would keep the older ones forever
      // while losing the one worth restoring. A board created again has a newer 'write' row on top.
      expire: db.prepare(
        "DELETE FROM board_history WHERE board IN (SELECT board FROM board_history h WHERE reason = 'delete' AND saved_at < ? AND version = (SELECT MAX(version) FROM board_history WHERE board = h.board))",
      ),
      total: db.prepare('SELECT COUNT(*) AS versions, COALESCE(SUM(bytes), 0) AS bytes FROM board_history'),
    };
    const state: HistoryState = { revision: REVISION, db, file, maxBytes: maxHistoryBytes(), total: 0, latest: new Map(), writes: 0, stmt };
    g[KEY] = state;
    maintain(state);
  } catch (error) {
    g[KEY] = undefined;
    db.close();
    throw error;
  }
  return g[KEY];
}

const sum = (rows: Record<string, unknown>[]) => rows.reduce((total, row) => total + Number(row.bytes), 0);

/**
 * Retention and upkeep, cheap enough to run on open and every MAINTENANCE_EVERY writes. Also
 * resyncs what is cached in memory, since a CLI script may have written to the same file.
 */
function maintain(h: HistoryState): void {
  const cutoff = new Date(Date.now() - DELETED_RETENTION_DAYS * 86_400_000).toISOString();
  h.stmt.expire.run(cutoff);
  h.total = Number(h.stmt.total.get()?.bytes ?? 0);
  h.latest.clear();
  // PASSIVE never waits on readers: it copies what it can and leaves the rest for next time,
  // so the WAL file does not grow without bound while the server runs for weeks.
  h.db.exec('PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(PASSIVE);');
}

/** Saves a version that is about to be replaced or deleted, within the per-board and global limits. */
export function recordVersion(board: BoardT, reason: HistoryEntry['reason'], author?: string): void {
  const h = open();
  // A workspace board is filed as "<workspace>/<id>": one table, no clash with a default board of the same id.
  const key = workspaceKey(board.id);
  const json = JSON.stringify(board);
  const data = compress(json);
  const replaced = h.stmt.sizeOf.get(key, board.version);
  h.stmt.insert.run(
    key,
    board.version,
    new Date().toISOString(),
    reason,
    board.title,
    board.cards.length,
    'br',
    data,
    data.length,
    Buffer.byteLength(json),
    author ?? null,
  );
  h.total += data.length - Number(replaced?.bytes ?? 0);
  h.total -= sum(h.stmt.trim.all(key, key, HISTORY_LIMIT));
  // The version just saved is never evicted: it is the one a user is most likely to want back.
  while (h.total > h.maxBytes) {
    const removed = h.stmt.evict.all(key, board.version);
    if (!removed.length) break;
    h.total -= sum(removed);
  }
  const cached = h.latest.get(key);
  if (cached !== undefined) h.latest.set(key, Math.max(cached, board.version));
  if (++h.writes % MAINTENANCE_EVERY === 0) maintain(h);
}

/** Newest first, at most `limit` entries. */
export function listVersions(id: string, limit = HISTORY_LIMIT): HistoryEntry[] {
  return open()
    .stmt.list.all(workspaceKey(id), limit)
    .map((row) => ({
      version: Number(row.version),
      savedAt: String(row.saved_at),
      reason: row.reason === 'delete' || row.reason === 'user' ? row.reason : 'write',
      title: String(row.title),
      cardCount: Number(row.card_count),
      bytes: Number(row.bytes),
      rawBytes: Number(row.raw_bytes),
      ...(row.author == null ? {} : { author: String(row.author) }),
    }));
}

/** The saved JSON of one version, unparsed: the store validates it before restoring. */
export function readVersion(id: string, version: number): string | null {
  const row = open().stmt.get.get(workspaceKey(id), version);
  return row ? decode(row.codec, row.data) : null;
}

/** Highest saved version, so a board created again after a delete keeps counting up. */
export function latestVersion(id: string): number {
  const h = open();
  const key = workspaceKey(id);
  const cached = h.latest.get(key);
  if (cached !== undefined) return cached;
  const row = h.stmt.latest.get(key);
  const version = row?.version == null ? 0 : Number(row.version);
  h.latest.set(key, version);
  return version;
}

/**
 * Forgets every saved version of a board, for content that must not be kept (a pasted secret).
 * secure_delete zeroes the deleted rows, incremental_vacuum drops the freed pages from the file and
 * the checkpoint empties the WAL file, which would otherwise still hold the deleted rows.
 */
export function purgeVersions(id: string): number {
  const h = open();
  h.db.exec('PRAGMA secure_delete = ON');
  try {
    const key = workspaceKey(id);
    const { changes } = h.stmt.purge.run(key);
    h.latest.delete(key);
    h.total = Number(h.stmt.total.get()?.bytes ?? 0);
    h.db.exec('PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);');
    return Number(changes);
  } finally {
    h.db.exec('PRAGMA secure_delete = OFF');
  }
}

/** Number of saved versions and their total size, for status and backup commands. */
export function historyStats(): HistoryStats {
  const h = open();
  const row = h.stmt.total.get();
  return { versions: Number(row?.versions ?? 0), bytes: Number(row?.bytes ?? 0), maxBytes: h.maxBytes };
}

/**
 * The open history connection, for small companion tables that must live in the same file (user feedback):
 * one connection, one WAL, one backup with VACUUM INTO. Callers must not keep statements across a reopen;
 * the returned object changes when the file or this module's revision does.
 */
export function historyDatabase(): DatabaseSync {
  return open().db;
}

/** Whether the history database is open or its file exists: reads can skip it instead of creating the file. */
export function historyExists(): boolean {
  const current = g[KEY];
  return current?.file === historyFile() || existsSync(historyFile());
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
