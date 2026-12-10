import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backupName, backupTime, createBackup, listBackups, nextBackupDelay, rotateBackups, vacuumInto } from './backup';

let root: string;
let dataDir: string;
let out: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'board-backup-'));
  dataDir = path.join(root, 'boards');
  out = path.join(root, 'backups');
  await mkdir(dataDir);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function makeHistory(file: string) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('kept')");
  return db;
}

describe('names', () => {
  it('names folders by UTC time and reads the time back', () => {
    const now = new Date('2026-12-10T08:30:05.123Z');
    expect(backupName(now)).toBe('board-backup-20261210-083005Z');
    expect(backupTime('board-backup-20261210-083005Z')).toEqual(new Date('2026-12-10T08:30:05Z'));
    expect(backupTime('board-backup-20261399-083005Z')).toBeNull();
    expect(backupTime('notes')).toBeNull();
  });
});

describe('createBackup', () => {
  it('copies boards, sources.json and a consistent history, with a manifest', async () => {
    await writeFile(path.join(dataDir, 'main.json'), JSON.stringify({ id: 'main', version: 4 }));
    await writeFile(path.join(dataDir, 'broken.json'), '{');
    await writeFile(path.join(dataDir, 'Not-A-Board.json'), '{}');
    const sources = path.join(root, 'sources.json');
    await writeFile(sources, '{}');
    const historyDb = path.join(root, 'history.sqlite');
    const live = await makeHistory(historyDb);
    try {
      const now = new Date('2026-12-10T08:30:00Z');
      const { path: made, manifest } = await createBackup({ dataDir, historyDb, sourcesFile: sources, dir: out, history: true, now });
      expect(path.basename(made)).toBe('board-backup-20261210-083000Z');
      expect(manifest).toMatchObject({ format: 'board-ai-backup', formatVersion: 1, createdBy: 'server', createdAt: now.toISOString() });
      expect(manifest.boards.map((b) => [b.id, b.version])).toEqual([
        ['broken', null],
        ['main', 4],
      ]);
      expect(manifest.sources?.file).toBe('sources.json');
      expect(manifest.history?.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.parse(await readFile(path.join(made, 'manifest.json'), 'utf8'))).toEqual(manifest);
      expect((await readdir(path.join(made, 'boards'))).toSorted()).toEqual(['broken.json', 'main.json']);
      const { DatabaseSync } = await import('node:sqlite');
      const copy = new DatabaseSync(path.join(made, 'history.sqlite'), { readOnly: true });
      expect(copy.prepare('SELECT v FROM t').get()).toEqual({ v: 'kept' });
      copy.close();
      await expect(createBackup({ dataDir, historyDb, sourcesFile: sources, dir: out, history: true, now })).rejects.toThrow('already exists');
      // No temporary folder is left behind by the failed attempt.
      expect(await readdir(out)).toEqual(['board-backup-20261210-083000Z']);
    } finally {
      live.close();
    }
  });

  it('works without boards folder, sources or history, and leaves history out unless asked', async () => {
    const { manifest } = await createBackup({ dataDir: path.join(root, 'none'), historyDb: path.join(root, 'none.sqlite'), sourcesFile: path.join(root, 'none.json'), dir: out, history: true });
    expect(manifest).toMatchObject({ boards: [], sources: null, history: null });
    const historyDb = path.join(root, 'h.sqlite');
    (await makeHistory(historyDb)).close();
    const second = await createBackup({ dataDir, historyDb, sourcesFile: '', dir: out, history: false, now: new Date('2030-01-01T00:00:00Z') });
    expect(second.manifest.history).toBeNull();
  });

  it('cleans up after a failure', async () => {
    await writeFile(path.join(root, 'bad.sqlite'), 'not a database');
    await expect(createBackup({ dataDir, historyDb: path.join(root, 'bad.sqlite'), sourcesFile: '', dir: out, history: true })).rejects.toThrow(/not a database/);
    expect(await readdir(out)).toEqual([]);
  });

  it('reports a boards folder it cannot list', async () => {
    const notADir = path.join(root, 'file');
    await writeFile(notADir, 'x');
    await expect(createBackup({ dataDir: notADir, historyDb: '', sourcesFile: '', dir: out, history: false })).rejects.toThrow('ENOTDIR');
  });

  it('vacuums into a new file only', async () => {
    const historyDb = path.join(root, 'h.sqlite');
    (await makeHistory(historyDb)).close();
    await vacuumInto(historyDb, path.join(root, 'copy.sqlite'));
    await expect(vacuumInto(historyDb, path.join(root, 'copy.sqlite'))).rejects.toThrow(/output file already exists/);
  });
});

describe('rotation', () => {
  it('lists only backup folders, removes the oldest beyond keep and schedules the next one', async () => {
    expect(await listBackups(out)).toEqual([]);
    expect(await nextBackupDelay(out, 3600, new Date())).toBe(0);
    await mkdir(out);
    for (const name of ['board-backup-20261201-000000Z', 'board-backup-20261203-000000Z', 'board-backup-20261202-000000Z', 'keep-me']) await mkdir(path.join(out, name));
    await writeFile(path.join(out, 'board-backup-20261204-000000Z'), 'a file, not a backup');
    expect((await listBackups(out)).map((b) => b.name)).toEqual(['board-backup-20261201-000000Z', 'board-backup-20261202-000000Z', 'board-backup-20261203-000000Z']);
    expect(await nextBackupDelay(out, 86400, new Date('2026-12-03T06:00:00Z'))).toBe(18 * 3600 * 1000);
    expect(await nextBackupDelay(out, 3600, new Date('2026-12-05T00:00:00Z'))).toBe(0);
    expect(await rotateBackups(out, 2)).toEqual(['board-backup-20261201-000000Z']);
    expect((await readdir(out)).toSorted()).toEqual(['board-backup-20261202-000000Z', 'board-backup-20261203-000000Z', 'board-backup-20261204-000000Z', 'keep-me']);
    expect(await rotateBackups(out, 5)).toEqual([]);
    await writeFile(path.join(root, 'flat'), 'x');
    await expect(listBackups(path.join(root, 'flat'))).rejects.toThrow('ENOTDIR');
  });
});
