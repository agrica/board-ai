/**
 * board backup / restore-backup. The backup layout and manifest are the ones the server's
 * scheduled backup writes (src/lib/sources/backup.ts); keep both in step:
 *
 *   board-backup-20261210-083000Z/
 *     manifest.json   { format, formatVersion, createdAt, createdBy, node, boards[], sources, history }
 *     boards/<id>.json
 *     sources.json    (when present)
 *     history.sqlite  (--with-history: a VACUUM INTO copy, consistent even while the server writes)
 *
 * Restoring goes through the running server (board_apply), so every board is validated by the
 * same schema as any write, the live page updates, and the version it replaces stays in the
 * history: a restore can itself be undone.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { errorCode, errorMessage, isObject } from './errors.mjs';

/** @import { BoardSchema, Env, McpClient } from './types.d.mts' */
/**
 * A board as stored in a backup: its id is checked against the manifest, the rest is left to the
 * schema and the server.
 * @typedef {Record<PropertyKey, unknown> & { id: string }} StoredBoard
 */
/** @typedef {{ file: string, bytes: number, sha256: string }} FileEntry */

export const BACKUP_FORMAT = 'board-ai-backup';
export const BACKUP_FORMAT_VERSION = 1;
const BOARD_FILE = /^[a-z0-9][a-z0-9_-]{0,63}\.json$/;
const BOARD_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Fields of a stored board that board_apply does not take: the server sets them. */
const STORED_ONLY = new Set(['id', 'cards', 'createdAt', 'updatedAt', 'version']);

/** @param {Buffer | string} data */
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * The same defaults as the server: paths come from the environment, else ./data in the working folder.
 * @param {Env} env
 * @param {string} cwd
 */
export function dataPaths(env, cwd) {
  return {
    dataDir: path.resolve(cwd, env.BOARD_DATA_DIR || path.join('data', 'boards')),
    historyDb: path.resolve(cwd, env.BOARD_HISTORY_DB || path.join('data', 'history.sqlite')),
    sourcesFile: path.resolve(cwd, env.BOARD_SOURCES || path.join('data', 'sources.json')),
  };
}

/** @param {Date} now */
export function backupName(now) {
  const iso = now.toISOString();
  return `board-backup-${iso.slice(0, 10).replaceAll('-', '')}-${iso.slice(11, 19).replaceAll(':', '')}Z`;
}

/**
 * @param {string} root
 * @param {string} target
 */
const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/**
 * A consistent copy of the live history database (WAL mode), which a file copy would not give.
 * @param {string} source
 * @param {string} target
 */
export async function vacuumInto(source, target) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
}

/**
 * Writes a backup folder at out (which must not exist, or be empty). Built under a temporary name
 * and renamed at the end, so an interrupted backup never looks complete.
 * @param {{ dataDir: string, historyDb: string, sourcesFile: string, out: string, history?: boolean, now?: Date }} options
 */
export async function createBackup({ dataDir, historyDb, sourcesFile, out, history, now = new Date() }) {
  if (inside(dataDir, out)) throw new Error(`The backup folder ${out} is inside the boards folder; choose another one with --out.`);
  if (existsSync(out) && (await readdir(out)).length) throw new Error(`${out} already exists and is not empty.`);
  const work = path.join(path.dirname(out), `.${path.basename(out)}.tmp`);
  await rm(work, { recursive: true, force: true });
  await mkdir(path.join(work, 'boards'), { recursive: true });
  try {
    /** @type {(FileEntry & { id: string, version: number | null })[]} */
    const boards = [];
    /** @type {string[]} */
    let names = [];
    try {
      names = (await readdir(dataDir)).filter((n) => BOARD_FILE.test(n)).toSorted();
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    for (const name of names) {
      const data = await readFile(path.join(dataDir, name));
      await writeFile(path.join(work, 'boards', name), data);
      /** @type {number | null} */
      let version = null;
      try {
        /** @type {unknown} */
        const parsed = JSON.parse(data.toString('utf8'));
        if (isObject(parsed) && typeof parsed.version === 'number' && Number.isInteger(parsed.version)) version = parsed.version;
      } catch {
        // A broken board file is still copied as is: it may be what the user wants back.
      }
      boards.push({ id: name.slice(0, -5), file: `boards/${name}`, version, bytes: data.length, sha256: sha256(data) });
    }
    /** @type {FileEntry | null} */
    let sources = null;
    if (existsSync(sourcesFile)) {
      const data = await readFile(sourcesFile);
      await writeFile(path.join(work, 'sources.json'), data);
      sources = { file: 'sources.json', bytes: data.length, sha256: sha256(data) };
    }
    /** @type {FileEntry | null} */
    let historyEntry = null;
    if (history && existsSync(historyDb)) {
      const target = path.join(work, 'history.sqlite');
      await vacuumInto(historyDb, target);
      const data = await readFile(target);
      historyEntry = { file: 'history.sqlite', bytes: data.length, sha256: sha256(data) };
    }
    const manifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: now.toISOString(),
      createdBy: 'cli',
      node: process.version,
      boards,
      sources,
      history: historyEntry,
    };
    await writeFile(path.join(work, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await rm(out, { recursive: true, force: true }); // an empty folder the user created
    await rename(work, out);
    return manifest;
  } catch (error) {
    await rm(work, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Reads and checks a backup: known format, every file present with its checksum, ids that are
 * board ids and files named after them (a crafted manifest cannot point outside the folder).
 * @param {string} dir
 */
export async function readBackup(dir) {
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
  } catch (error) {
    throw new Error(`${dir} is not a board-ai backup: cannot read manifest.json (${errorCode(error) ?? errorMessage(error)}).`, { cause: error });
  }
  if (!isObject(parsed) || parsed.format !== BACKUP_FORMAT) throw new Error(`${dir} is not a board-ai backup (unknown manifest format).`);
  const manifest = parsed;
  if (typeof manifest.formatVersion !== 'number' || !Number.isInteger(manifest.formatVersion) || manifest.formatVersion > BACKUP_FORMAT_VERSION) {
    throw new Error(`This backup uses format ${manifest.formatVersion}, newer than this CLI understands (${BACKUP_FORMAT_VERSION}): update board-ai first.`);
  }
  /**
   * @param {unknown} entry
   * @param {string} expected
   */
  const check = async (entry, expected) => {
    /** @type {Record<PropertyKey, unknown>} */
    const listed = isObject(entry) ? entry : {};
    if (listed.file !== expected) throw new Error(`manifest.json lists an unexpected file "${listed.file}".`);
    const data = await readFile(path.join(dir, expected)).catch((error) => {
      throw new Error(`${expected} is missing from the backup (${errorCode(error)}).`);
    });
    if (sha256(data) !== listed.sha256) throw new Error(`${expected} does not match its checksum: the backup is damaged.`);
    return data;
  };
  /** @type {StoredBoard[]} */
  const boards = [];
  for (const entry of Array.isArray(manifest.boards) ? manifest.boards : []) {
    const id = isObject(entry) ? entry.id : undefined;
    if (typeof id !== 'string' || !BOARD_ID.test(id)) throw new Error(`manifest.json lists an invalid board id "${id}".`);
    const data = await check(entry, `boards/${id}.json`);
    /** @type {unknown} */
    let board;
    try {
      board = JSON.parse(data.toString('utf8'));
    } catch (error) {
      throw new Error(`boards/${id}.json is not valid JSON: ${errorMessage(error)}`, { cause: error });
    }
    if (!isObject(board) || board.id !== id) throw new Error(`boards/${id}.json holds board "${isObject(board) ? board.id : undefined}".`);
    boards.push({ ...board, id });
  }
  const sources = manifest.sources ? await check(manifest.sources, 'sources.json') : null;
  if (manifest.history) await check(manifest.history, 'history.sqlite');
  return { manifest, boards, sources, history: manifest.history ? path.join(dir, 'history.sqlite') : null };
}

/**
 * The board schema when it can be loaded without a build: the repository's schema.ts under a
 * Node.js that strips types. A release has no sources, and then the server's validation (every
 * board goes through board_apply) is the only one.
 * @param {string} [file]
 * @returns {Promise<BoardSchema | null>}
 */
export async function loadBoardSchema(file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/lib/board/schema.ts')) {
  if (!existsSync(file)) return null;
  try {
    // The module is only known at run time (its import is typed any): Board is a zod schema, of
    // which only safeParse is used, checked here before it is trusted.
    const schema = await import(pathToFileURL(file).href);
    return isObject(schema.Board) && typeof schema.Board.safeParse === 'function' ? schema.Board : null;
  } catch {
    return null;
  }
}

/** @param {{ issues: { path: PropertyKey[], message: string }[] }} error */
const issues = (error) => error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');

/**
 * What board_apply takes to rebuild a stored board exactly: its settings and its cards without timestamps.
 * @param {StoredBoard} board
 */
export function applyInput(board) {
  const settings = Object.fromEntries(Object.entries(board).filter(([key]) => !STORED_ONLY.has(key)));
  if (board.cards != null && !Array.isArray(board.cards)) throw new Error(`Board "${board.id}": "cards" is not a list.`);
  /** @type {unknown[]} */
  const stored = board.cards ?? [];
  const cards = stored.map((card) => {
    if (!isObject(card)) return card;
    const { updatedAt: _updatedAt, ...rest } = card;
    return rest;
  });
  return { ...settings, cards };
}

/** @param {unknown[]} values */
const quoteList = (values) => (values.length ? values.map((v) => JSON.stringify(String(v))).join(', ') : 'none');
/** @param {unknown} value */
const strings = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);

/**
 * The environment variable an HTTP source reads its secret from (auth.env), if any.
 * @param {unknown} source
 */
const authEnv = (source) => {
  const auth = isObject(source) ? source.auth : undefined;
  return isObject(auth) ? auth.env : undefined;
};

/**
 * What a sources.json lets the server reach, for the user to review before restoring one: the file
 * roots it reads, the hosts it polls, the environment variables it sends as secrets and where it
 * writes backups. A checksum only proves the backup is intact, not who wrote it.
 * @param {Buffer} data
 */
export function describeSources(data) {
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(data.toString('utf8'));
  } catch {
    return ['  (not valid JSON: the server will refuse it)'];
  }
  /** @type {Record<PropertyKey, unknown>} */
  const config = isObject(parsed) ? parsed : {};
  /** @type {Record<PropertyKey, unknown>} */
  const http = isObject(config.http) ? config.http : {};
  /** @type {unknown[]} */
  const sources = Array.isArray(http.sources) ? http.sources : [];
  const envs = [...new Set(strings(sources.map(authEnv)))];
  const backupDir = isObject(config.backup) ? config.backup.dir : undefined;
  return [
    `  file roots: ${quoteList(strings(config.roots))}`,
    `  HTTP hosts: ${quoteList(strings(http.hosts))}`,
    `  secrets read from environment variables: ${quoteList(envs)}`,
    `  backup folder: ${typeof backupDir === 'string' ? JSON.stringify(backupDir) : 'none'}`,
  ];
}

/**
 * Restores a backup through the server. Nothing is written when a board fails validation or, without
 * force, when a board (or, with withSources, sources.json) already exists with other content.
 * sources.json decides which local files and LAN hosts the server reads, so it is only installed
 * with withSources (--with-sources); otherwise its reach is shown and it stays in the backup.
 * @param {{ dir: string, force?: boolean, client: McpClient, sourcesFile: string, schema?: BoardSchema | null, withSources?: boolean }} options
 * @returns {Promise<string[]>}
 */
export async function restoreBackup({ dir, force, client, sourcesFile, schema, withSources = false }) {
  const backup = await readBackup(dir);
  const { sources } = backup;
  /** @type {string[]} */
  const problems = [];
  if (schema) {
    for (const board of backup.boards) {
      const parsed = schema.safeParse(board);
      if (!parsed.success) problems.push(`${board.id}: ${issues(parsed.error)}`);
    }
  }
  if (problems.length) throw new Error(`The backup holds invalid boards, nothing was restored:\n  ${problems.join('\n  ')}`);

  /** @type {string[]} */
  const existing = [];
  for (const board of backup.boards) {
    const { text } = await client.callTool('board_get', { board: board.id });
    if (!text.includes('(version 0)')) existing.push(board.id);
  }
  let sourcesAction = 'none';
  if (sources) {
    const current = existsSync(sourcesFile) ? await readFile(sourcesFile) : null;
    sourcesAction = current === null ? 'write' : current.equals(sources) ? 'same' : 'overwrite';
    if (!withSources && sourcesAction !== 'same') sourcesAction = 'skip';
  }
  if (!force && (existing.length || sourcesAction === 'overwrite')) {
    const what = [...existing.map((id) => `board "${id}"`), ...(sourcesAction === 'overwrite' ? ['sources.json'] : [])];
    throw new Error(`Already present: ${what.join(', ')}. Nothing was restored; pass --force to replace them (the replaced boards stay in the history).`);
  }

  /** @type {string[]} */
  const report = [];
  for (const board of backup.boards) {
    const { text } = await client.callTool('board_apply', { board: board.id, ...applyInput(board), prune: true, ...(force ? { confirm: true } : { expectedVersion: 0 }) });
    report.push(text.split('\n', 1)[0] ?? '');
  }
  // sourcesAction is only write, overwrite or skip when the backup holds a sources.json.
  if (sources && (sourcesAction === 'write' || sourcesAction === 'overwrite')) {
    await mkdir(path.dirname(sourcesFile), { recursive: true });
    if (sourcesAction === 'overwrite') await writeFile(`${sourcesFile}.bak`, await readFile(sourcesFile));
    const tmp = `${sourcesFile}.${process.pid}.tmp`;
    await writeFile(tmp, sources);
    await rename(tmp, sourcesFile);
    report.push(`sources.json restored${sourcesAction === 'overwrite' ? ' (previous file kept as sources.json.bak)' : ''}: restart the server to use it. It lets the server reach:`, ...describeSources(sources));
  } else if (sources && sourcesAction === 'skip') {
    report.push(
      `sources.json not restored: it is left in the backup (${path.join(dir, 'sources.json')}). It would let the server reach:`,
      ...describeSources(sources),
      'If you trust it, restore it with --with-sources.',
    );
  }
  if (backup.history) {
    // The server keeps the history database open: replacing it under a running server would lose
    // or corrupt writes, so this step stays manual.
    report.push(`History copy left in the backup: ${backup.history}. To use it, stop the server and copy it over the history database.`);
  }
  return report;
}
