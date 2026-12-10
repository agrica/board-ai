import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Backups of the board data: every board file, sources.json and, on request, a consistent copy
 * of the history database made with VACUUM INTO (safe on the live database, unlike copying a
 * WAL-mode file). The CLI (scripts/lib/backup.mjs) writes the same layout and manifest, so
 * "board restore-backup" reads both; keep the two in step.
 *
 *   board-backup-20261210-083000Z/
 *     manifest.json   { format, formatVersion, createdAt, createdBy, boards[], sources, history }
 *     boards/<id>.json
 *     sources.json    (when present)
 *     history.sqlite  (with history)
 */

export const BACKUP_FORMAT = 'board-ai-backup';
export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_NAME = /^board-backup-(\d{8})-(\d{6})Z$/;
const BOARD_FILE = /^[a-z0-9][a-z0-9_-]{0,63}\.json$/;

export interface ManifestFile {
  file: string;
  bytes: number;
  sha256: string;
}
export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  createdAt: string;
  createdBy: 'cli' | 'server';
  node: string;
  boards: (ManifestFile & { id: string; version: number | null })[];
  sources: ManifestFile | null;
  history: ManifestFile | null;
}

export interface BackupOptions {
  dataDir: string;
  historyDb: string;
  sourcesFile: string;
  /** Folder that receives the backup folder. */
  dir: string;
  history: boolean;
  now?: Date;
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** board-backup-YYYYMMDD-HHMMSSZ, in UTC so names sort by time whatever the time zone. */
export function backupName(now: Date): string {
  const iso = now.toISOString(); // 2026-12-10T08:30:00.000Z
  return `board-backup-${iso.slice(0, 10).replaceAll('-', '')}-${iso.slice(11, 19).replaceAll(':', '')}Z`;
}

/** When a backup folder name says it was made, or null for any other name. */
export function backupTime(name: string): Date | null {
  const match = BACKUP_NAME.exec(name);
  if (!match) return null;
  const [d, t] = [match[1]!, match[2]!];
  const time = new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`);
  return Number.isNaN(time.getTime()) ? null : time;
}

/** A consistent copy of a SQLite database, even while another process writes to it. */
export async function vacuumInto(source: string, target: string): Promise<void> {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(/*turbopackIgnore: true*/ source, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
}

async function copyFile(from: string, to: string): Promise<ManifestFile & { data: Buffer }> {
  const data = await readFile(/*turbopackIgnore: true*/ from);
  await writeFile(/*turbopackIgnore: true*/ to, data);
  return { file: '', bytes: data.length, sha256: sha256(data), data };
}

/**
 * Writes one backup folder and returns its path and manifest. It is built under a temporary name
 * and renamed at the end, so a crash never leaves a half backup that rotation would count.
 */
export async function createBackup(options: BackupOptions): Promise<{ path: string; manifest: BackupManifest }> {
  const now = options.now ?? new Date();
  const name = backupName(now);
  const final = path.join(/*turbopackIgnore: true*/ options.dir, name);
  if (existsSync(final)) throw new Error(`${name} already exists`);
  const work = path.join(/*turbopackIgnore: true*/ options.dir, `.${name}.tmp`);
  await rm(work, { recursive: true, force: true });
  await mkdir(path.join(work, 'boards'), { recursive: true });
  try {
    const boards: BackupManifest['boards'] = [];
    let names: string[] = [];
    try {
      names = (await readdir(/*turbopackIgnore: true*/ options.dataDir)).filter((n) => BOARD_FILE.test(n)).toSorted();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    for (const file of names) {
      const copied = await copyFile(path.join(/*turbopackIgnore: true*/ options.dataDir, file), path.join(work, 'boards', file));
      let version: number | null = null;
      try {
        const parsed = JSON.parse(copied.data.toString('utf8')) as { version?: unknown };
        if (Number.isInteger(parsed.version)) version = parsed.version as number;
      } catch {
        // A broken board file is still copied as is: it may be what the user wants back.
      }
      boards.push({ id: file.slice(0, -5), file: `boards/${file}`, version, bytes: copied.bytes, sha256: copied.sha256 });
    }
    let sources: ManifestFile | null = null;
    if (existsSync(options.sourcesFile)) {
      const copied = await copyFile(options.sourcesFile, path.join(work, 'sources.json'));
      sources = { file: 'sources.json', bytes: copied.bytes, sha256: copied.sha256 };
    }
    let history: ManifestFile | null = null;
    if (options.history && existsSync(options.historyDb)) {
      const target = path.join(work, 'history.sqlite');
      await vacuumInto(options.historyDb, target);
      const data = await readFile(target);
      history = { file: 'history.sqlite', bytes: data.length, sha256: sha256(data) };
    }
    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      createdAt: now.toISOString(),
      createdBy: 'server',
      node: process.version,
      boards,
      sources,
      history,
    };
    await writeFile(path.join(work, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await rename(work, final);
    return { path: final, manifest };
  } catch (error) {
    await rm(work, { recursive: true, force: true });
    throw error;
  }
}

/** Backup folders in dir, oldest first. Only names this code writes count, so nothing else is ever removed. */
export async function listBackups(dir: string): Promise<{ name: string; time: Date }[]> {
  let entries: string[];
  try {
    entries = await readdir(/*turbopackIgnore: true*/ dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const found: { name: string; time: Date }[] = [];
  for (const name of entries) {
    const time = backupTime(name);
    if (!time) continue;
    const info = await stat(path.join(/*turbopackIgnore: true*/ dir, name)).catch(() => null);
    if (info?.isDirectory()) found.push({ name, time });
  }
  return found.toSorted((a, b) => a.time.getTime() - b.time.getTime());
}

/** Removes the oldest backups beyond keep; returns the removed names. */
export async function rotateBackups(dir: string, keep: number): Promise<string[]> {
  const all = await listBackups(dir);
  const removed = all.slice(0, Math.max(0, all.length - keep)).map((b) => b.name);
  for (const name of removed) await rm(path.join(/*turbopackIgnore: true*/ dir, name), { recursive: true, force: true });
  return removed;
}

/** Milliseconds until the next scheduled backup: now if the newest is older than every, else when it will be. */
export async function nextBackupDelay(dir: string, everyS: number, now: Date): Promise<number> {
  const newest = (await listBackups(dir)).at(-1);
  if (!newest) return 0;
  return Math.max(0, newest.time.getTime() + everyS * 1000 - now.getTime());
}
