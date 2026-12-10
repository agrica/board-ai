import 'server-only';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { brotliCompress, brotliCompressSync, brotliDecompressSync, constants, type BrotliOptions } from 'node:zlib';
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
 *
 * Writes are cheap: in WAL mode the connection runs with synchronous=NORMAL (an app crash loses
 * nothing; only a power cut can drop the last few commits, acceptable for a safety net) and each
 * save is one transaction. The store queues saves (queueVersion) instead of recording them inline:
 * compression runs on the libuv thread pool, outside the board's write lock, and saves of one board
 * are stored in the order they were queued. Every read of a board's history (list, read, stats)
 * first stores that board's pending saves synchronously, so a queued version is visible to any
 * reader as soon as it is queued; latestVersion counts pending versions too, so none is reused.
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
const REVISION = 4;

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
  /** Queued saves not stored yet, oldest first (see queueVersion). */
  pending: PendingSave[];
  /** Tail of the save queue of each board key, so saves of one board are stored in order. */
  chains: Map<string, Promise<void>>;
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

/** A version captured at write time, waiting to be compressed and stored. */
interface PendingSave {
  key: string;
  version: number;
  savedAt: string;
  reason: HistoryEntry['reason'];
  title: string;
  cardCount: number;
  json: string;
  author: string | null;
  /** Stored (or given up) already: by the queue, or synchronously by a reader that could not wait. */
  done: boolean;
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
const brotliOptions = (size: number): BrotliOptions => ({
  params: {
    [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
    [constants.BROTLI_PARAM_QUALITY]: 5,
    [constants.BROTLI_PARAM_SIZE_HINT]: size,
  },
});

export function compress(json: string): Uint8Array {
  const input = Buffer.from(json, 'utf8');
  return brotliCompressSync(input, brotliOptions(input.length));
}

const brotliCompressAsync = promisify(brotliCompress);

/** compress() on the thread pool: the event loop (and every other board) keeps running meanwhile. */
async function compressAsync(json: string): Promise<Uint8Array> {
  const input = Buffer.from(json, 'utf8');
  return brotliCompressAsync(input, brotliOptions(input.length));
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
    const journal = db.prepare('PRAGMA journal_mode = WAL').get()?.journal_mode;
    db.exec('PRAGMA busy_timeout = 2000');
    // In WAL mode NORMAL only syncs at checkpoints and stays consistent after any crash: a power cut
    // can at worst lose the last commits. Outside WAL (a file system without shared memory) keep FULL.
    if (journal === 'wal') db.exec('PRAGMA synchronous = NORMAL');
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
      // some node:sqlite releases fail numbered parameters (?1) with "column index out of range".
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
    const state: HistoryState = { revision: REVISION, db, file, maxBytes: maxHistoryBytes(), total: 0, latest: new Map(), writes: 0, pending: [], chains: new Map(), stmt };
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

function pendingSave(board: BoardT, reason: HistoryEntry['reason'], author?: string): PendingSave {
  return {
    // A workspace board is filed as "<workspace>/<id>": one table, no clash with a default board of the same id.
    key: workspaceKey(board.id),
    version: board.version,
    savedAt: new Date().toISOString(),
    reason,
    title: board.title,
    cardCount: board.cards.length,
    json: JSON.stringify(board),
    author: author ?? null,
    done: false,
  };
}

/** Stores one version in a single transaction, within the per-board and global limits. */
function store(h: HistoryState, entry: PendingSave, data: Uint8Array): void {
  entry.done = true;
  const at = h.pending.indexOf(entry);
  if (at >= 0) h.pending.splice(at, 1);
  const { key, version } = entry;
  let total = h.total;
  h.db.exec('BEGIN IMMEDIATE');
  try {
    const replaced = h.stmt.sizeOf.get(key, version);
    h.stmt.insert.run(key, version, entry.savedAt, entry.reason, entry.title, entry.cardCount, 'br', data, data.length, Buffer.byteLength(entry.json), entry.author);
    total += data.length - Number(replaced?.bytes ?? 0);
    total -= sum(h.stmt.trim.all(key, key, HISTORY_LIMIT));
    // The version just saved is never evicted: it is the one a user is most likely to want back.
    while (total > h.maxBytes) {
      const removed = h.stmt.evict.all(key, version);
      if (!removed.length) break;
      total -= sum(removed);
    }
    h.db.exec('COMMIT');
  } catch (error) {
    if (h.db.isTransaction) h.db.exec('ROLLBACK');
    throw error;
  }
  h.total = total;
  const cached = h.latest.get(key);
  if (cached !== undefined) h.latest.set(key, Math.max(cached, version));
  if (++h.writes % MAINTENANCE_EVERY === 0) maintain(h);
}

/**
 * Stores the pending saves of one board key (every key when omitted) synchronously, in queue order.
 * A failed save is logged and dropped, like a failed queued one: history must not break reads.
 */
function flush(h: HistoryState, key?: string): void {
  for (const entry of h.pending.filter((e) => key === undefined || e.key === key)) {
    if (entry.done) continue;
    try {
      store(h, entry, compress(entry.json));
    } catch (error) {
      console.error(`[board] could not save history of ${entry.key}:`, (error as Error).message);
    }
  }
}

/** Saves a version that is about to be replaced or deleted, synchronously (after the board's queued saves). */
export function recordVersion(board: BoardT, reason: HistoryEntry['reason'], author?: string): void {
  const h = open();
  const entry = pendingSave(board, reason, author);
  flush(h, entry.key);
  store(h, entry, compress(entry.json));
}

/**
 * Queues a version to save, for the store's write path: the board is captured now, compressed on
 * the thread pool and stored after the board's earlier queued saves. The returned promise settles
 * once it is stored (or rejects if storing failed); readers do not need to wait for it, since they
 * flush the queue first. Opening the database happens now, so an unusable history throws here.
 */
export function queueVersion(board: BoardT, reason: HistoryEntry['reason'], author?: string): Promise<void> {
  const h = open();
  const entry = pendingSave(board, reason, author);
  h.pending.push(entry);
  const run = (h.chains.get(entry.key) ?? Promise.resolve()).then(async () => {
    if (entry.done) return;
    const data = await compressAsync(entry.json);
    // A reader, a purge or closeHistory may have handled it while it was being compressed.
    if (!entry.done) store(h, entry, data);
  });
  const tail = run.catch(() => {});
  h.chains.set(entry.key, tail);
  void tail.then(() => {
    if (h.chains.get(entry.key) === tail) h.chains.delete(entry.key);
  });
  return run;
}

/** Stores every queued save now (tests, shutdown). */
export function flushHistory(): void {
  const h = g[KEY];
  if (h?.db.isOpen) flush(h);
}

/** Newest first, at most `limit` entries. */
export function listVersions(id: string, limit = HISTORY_LIMIT): HistoryEntry[] {
  const h = open();
  const key = workspaceKey(id);
  flush(h, key);
  return h.stmt.list
    .all(key, limit)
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
  const h = open();
  const key = workspaceKey(id);
  flush(h, key);
  const row = h.stmt.get.get(key, version);
  return row ? decode(row.codec, row.data) : null;
}

/** Highest saved or queued version, so a board created again after a delete keeps counting up. */
export function latestVersion(id: string): number {
  const h = open();
  const key = workspaceKey(id);
  let version = h.latest.get(key);
  if (version === undefined) {
    const row = h.stmt.latest.get(key);
    version = row?.version == null ? 0 : Number(row.version);
    h.latest.set(key, version);
  }
  for (const entry of h.pending) if (entry.key === key && entry.version > version) version = entry.version;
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
    // Queued saves of this board must not land after the purge.
    for (const entry of h.pending.filter((e) => e.key === key)) {
      entry.done = true;
      h.pending.splice(h.pending.indexOf(entry), 1);
    }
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
  flush(h);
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

/** Closes the connection after storing the queued saves, which belong to this file. */
export function closeHistory(): void {
  const h = g[KEY];
  if (h?.db.isOpen) flush(h);
  g[KEY] = undefined;
  if (h?.db.isOpen) h.db.close();
}
