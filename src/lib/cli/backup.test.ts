import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyInput, backupName, dataPaths, describeSources, loadBoardSchema, readBackup } from '../../../scripts/lib/backup.mjs';
import { Board } from '@/lib/board/schema';
import { createBackup as createServerBackup } from '@/lib/sources/backup';
import { cliHarness } from './harness';

let h: Awaited<ReturnType<typeof cliHarness>>;
let env: Record<string, string>;
let sources: string;
beforeEach(async () => {
  h = await cliHarness();
  sources = path.join(path.dirname(h.ctx.dir), 'sources.json');
  env = { BOARD_DATA_DIR: h.ctx.dir, BOARD_HISTORY_DB: h.ctx.historyDb, BOARD_SOURCES: sources };
});
afterEach(async () => {
  await h.ctx.cleanup();
});

const NOW = () => new Date('2026-12-10T08:30:00Z');
const run = (argv: string[], over = {}) => h.run(argv, { env, now: NOW, schema: Board, ...over });
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const keys = (m: Record<string, unknown>) => Object.keys(m).toSorted();

describe('backup', () => {
  it('writes boards, sources.json and the history into a dated folder', async () => {
    await h.ctx.store.putCards('main', [{ id: 'k', title: 'K', content: { type: 'kpi', value: 1 } }]);
    await h.ctx.store.patchCards('main', [{ card: 'k', content: { value: 2 } }]);
    await writeFile(sources, '{}');
    expect(await run(['backup', '--with-history'])).toBe(0);
    const folder = path.join(h.work, 'data', 'backups', 'board-backup-20261210-083000Z');
    expect(h.io.out).toBe(`Backup written to ${folder}: 1 board(s), sources.json, history.\n`);
    expect((await readdir(folder)).toSorted()).toEqual(['boards', 'history.sqlite', 'manifest.json', 'sources.json']);
    const manifest = JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ format: 'board-ai-backup', formatVersion: 1, createdBy: 'cli', boards: [{ id: 'main', version: 2 }] });
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(folder, 'history.sqlite'), { readOnly: true });
    expect((db.prepare('SELECT COUNT(*) AS n FROM board_history').get() as { n: number }).n).toBe(1);
    db.close();

    h.reset();
    expect(await run(['backup'])).toBe(1);
    expect(h.io.err).toContain('already exists and is not empty');
    expect(await run(['backup', '--out', path.join(h.ctx.dir, 'inside')])).toBe(1);
    expect(h.io.err).toContain('inside the boards folder');
    await mkdir(path.join(h.work, 'empty'));
    h.reset();
    expect(await run(['backup', '--out', 'empty'])).toBe(0);
    expect(h.io.out).toContain('1 board(s), sources.json.');
  });
});

async function makeBackup() {
  await h.ctx.store.applyBoard('main', { title: 'Principal', sections: [{ id: 's', title: 'S' }], cards: [{ id: 'k', title: 'K', section: 's', content: { type: 'kpi', value: 1 } }] });
  await h.ctx.store.putCards('other', [{ id: 'n', title: 'N', content: { type: 'markdown', markdown: 'x' } }]);
  await writeFile(sources, '{"system":[]}');
  expect(await run(['backup', '--out', 'bk', '--with-history'])).toBe(0);
  return path.join(h.work, 'bk');
}

describe('restore-backup', () => {
  it('restores deleted boards and sources.json through the server', async () => {
    const dir = await makeBackup();
    await h.ctx.store.deleteBoard('main');
    await h.ctx.store.deleteBoard('other');
    const { rm } = await import('node:fs/promises');
    await rm(sources);
    h.reset();
    expect(await run(['restore-backup', 'bk'])).toBe(0);
    const restored = await h.ctx.store.getBoard('main');
    expect(restored).toMatchObject({ title: 'Principal', sections: [{ id: 's' }], cards: [{ id: 'k', section: 's', content: { value: 1 } }] });
    expect(await h.ctx.store.getBoard('other')).not.toBeNull();
    expect(await readFile(sources, 'utf8').catch(() => null)).toBeNull();
    expect(h.io.out).toContain(`sources.json not restored: it is left in the backup (${path.join(dir, 'sources.json')})`);
    expect(h.io.out).toContain('If you trust it, restore it with --with-sources.');
    expect(h.io.out).toContain(`History copy left in the backup: ${path.join(dir, 'history.sqlite')}`);

    h.reset();
    expect(await run(['restore-backup', 'bk', '--with-sources', '--force'])).toBe(0);
    expect(await readFile(sources, 'utf8')).toBe('{"system":[]}');
    expect(h.io.out).toContain('sources.json restored: restart the server');
  });

  it('restores a backup written by the server (sources.json backup block)', async () => {
    // Two writers share one format: the server's automatic backups (src/lib/sources/backup.ts) and the
    // CLI (scripts/lib/backup.mjs, copied whole into the release, so it cannot import the TypeScript one).
    const cliDir = await makeBackup();
    const { path: serverDir } = await createServerBackup({
      dataDir: h.ctx.dir,
      historyDb: h.ctx.historyDb,
      sourcesFile: sources,
      dir: path.join(h.work, 'auto'),
      history: true,
      now: NOW(),
    });
    const [cliManifest, serverManifest] = await Promise.all([cliDir, serverDir].map(async (d) => JSON.parse(await readFile(path.join(d, 'manifest.json'), 'utf8'))));
    expect(keys(serverManifest)).toEqual(keys(cliManifest));
    expect(serverManifest.boards).toEqual(cliManifest.boards);
    expect(serverManifest.sources).toEqual(cliManifest.sources);
    expect(serverManifest.history).toMatchObject({ file: 'history.sqlite' });

    await h.ctx.store.deleteBoard('main');
    h.reset();
    expect(await run(['restore-backup', serverDir, '--with-sources', '--force'])).toBe(0);
    expect(await h.ctx.store.getBoard('main')).toMatchObject({ title: 'Principal', cards: [{ id: 'k' }] });
  });

  it('shows what a backed-up sources.json can reach', () => {
    const config = { roots: ['../projet'], http: { hosts: ['nas.local:8080'], sources: [{ auth: { env: 'NAS_TOKEN' } }, { auth: { env: 'NAS_TOKEN' } }, {}] }, backup: { dir: '../sauvegardes' } };
    expect(describeSources(Buffer.from(JSON.stringify(config)))).toEqual([
      '  file roots: "../projet"',
      '  HTTP hosts: "nas.local:8080"',
      '  secrets read from environment variables: "NAS_TOKEN"',
      '  backup folder: "../sauvegardes"',
    ]);
    expect(describeSources(Buffer.from('{}'))).toEqual(['  file roots: none', '  HTTP hosts: none', '  secrets read from environment variables: none', '  backup folder: none']);
    expect(describeSources(Buffer.from('{"http":{"sources":"x"}}'))).toContain('  HTTP hosts: none');
    expect(describeSources(Buffer.from('{'))).toEqual(['  (not valid JSON: the server will refuse it)']);
  });

  it('refuses to overwrite without --force, then replaces with it', async () => {
    await makeBackup();
    await h.ctx.store.putCards('main', [{ id: 'extra', title: 'E', content: { type: 'markdown', markdown: 'y' } }]);
    await writeFile(sources, '{"files":[]}');
    h.reset();
    expect(await run(['restore-backup', 'bk'])).toBe(1);
    expect(h.io.err).toContain('Already present: board "main", board "other". Nothing was restored');
    h.reset();
    expect(await run(['restore-backup', 'bk', '--with-sources'])).toBe(1);
    expect(h.io.err).toContain('Already present: board "main", board "other", sources.json. Nothing was restored');
    expect((await h.ctx.store.getBoard('main'))?.cards.map((c) => c.id)).toEqual(['k', 'extra']);

    expect(await run(['restore-backup', 'bk', '--force'])).toBe(0);
    // Boards only: the user's sources.json stays as it is without --with-sources.
    expect(await readFile(sources, 'utf8')).toBe('{"files":[]}');
    expect(await run(['restore-backup', 'bk', '--force', '--with-sources'])).toBe(0);
    expect((await h.ctx.store.getBoard('main'))?.cards.map((c) => c.id)).toEqual(['k']);
    expect(await readFile(sources, 'utf8')).toBe('{"system":[]}');
    expect(await readFile(`${sources}.bak`, 'utf8')).toBe('{"files":[]}');
    // The replaced version stays in the history: the restore can be undone.
    expect((await h.ctx.store.boardHistory('main')).length).toBeGreaterThan(0);
  });

  it('keeps an identical sources.json without asking for --force', async () => {
    await makeBackup();
    await h.ctx.store.deleteBoard('main');
    await h.ctx.store.deleteBoard('other');
    h.reset();
    expect(await run(['restore-backup', 'bk'], { schema: null })).toBe(0);
    expect(h.io.out).not.toContain('sources.json restored');
  });

  it('refuses invalid or damaged backups before writing anything', async () => {
    const dir = await makeBackup();
    await h.ctx.store.deleteBoard('main');
    const file = path.join(dir, 'boards', 'main.json');
    const board = JSON.parse(await readFile(file, 'utf8'));
    board.cards[0].content.type = 'nope';
    const text = JSON.stringify(board);
    await writeFile(file, text);
    h.reset();
    expect(await run(['restore-backup', 'bk'])).toBe(1);
    expect(h.io.err).toContain('does not match its checksum');

    const manifestFile = path.join(dir, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
    manifest.boards[0].sha256 = sha(text);
    await writeFile(manifestFile, JSON.stringify(manifest));
    h.reset();
    expect(await run(['restore-backup', 'bk'])).toBe(1);
    expect(h.io.err).toContain('The backup holds invalid boards, nothing was restored:\n  main: cards.0.content');
    expect(await h.ctx.store.getBoard('main')).toBeNull();
    // Without a local schema the server still refuses it.
    h.reset();
    await h.ctx.store.deleteBoard('other');
    expect(await run(['restore-backup', 'bk'], { schema: null })).toBe(1);
    expect(await h.ctx.store.getBoard('main')).toBeNull();
  });

  it('checks the manifest strictly', async () => {
    const dir = path.join(h.work, 'fake');
    await mkdir(path.join(dir, 'boards'), { recursive: true });
    const save = (m: unknown) => writeFile(path.join(dir, 'manifest.json'), JSON.stringify(m));
    await expect(readBackup(dir)).rejects.toThrow('cannot read manifest.json');
    await save({ format: 'other' });
    await expect(readBackup(dir)).rejects.toThrow('unknown manifest format');
    await save({ format: 'board-ai-backup', formatVersion: 2 });
    await expect(readBackup(dir)).rejects.toThrow('newer than this CLI understands');
    await save({ format: 'board-ai-backup', formatVersion: 1, boards: [{ id: '../x', file: '../x.json' }] });
    await expect(readBackup(dir)).rejects.toThrow('invalid board id');
    await save({ format: 'board-ai-backup', formatVersion: 1, boards: [{ id: 'x', file: '../x.json' }] });
    await expect(readBackup(dir)).rejects.toThrow('unexpected file "../x.json"');
    await save({ format: 'board-ai-backup', formatVersion: 1, boards: [{ id: 'x', file: 'boards/x.json' }] });
    await expect(readBackup(dir)).rejects.toThrow('boards/x.json is missing');
    await writeFile(path.join(dir, 'boards', 'x.json'), '{');
    await save({ format: 'board-ai-backup', formatVersion: 1, boards: [{ id: 'x', file: 'boards/x.json', sha256: sha('{') }] });
    await expect(readBackup(dir)).rejects.toThrow('is not valid JSON');
    await writeFile(path.join(dir, 'boards', 'x.json'), '{"id":"y"}');
    await save({ format: 'board-ai-backup', formatVersion: 1, boards: [{ id: 'x', file: 'boards/x.json', sha256: sha('{"id":"y"}') }], history: { file: 'history.sqlite', sha256: 'x' } });
    await expect(readBackup(dir)).rejects.toThrow('holds board "y"');
    await save({ format: 'board-ai-backup', formatVersion: 1, history: { file: 'history.sqlite', sha256: 'x' } });
    await expect(readBackup(dir)).rejects.toThrow('history.sqlite is missing');
    expect(await run(['restore-backup'])).toBe(2);
  });
});

describe('backup helpers', () => {
  it('uses the server defaults for paths', () => {
    expect(dataPaths({}, '/w')).toEqual({ dataDir: path.resolve('/w', 'data', 'boards'), historyDb: path.resolve('/w', 'data', 'history.sqlite'), sourcesFile: path.resolve('/w', 'data', 'sources.json') });
    expect(backupName(new Date('2026-01-02T03:04:05Z'))).toBe('board-backup-20260102-030405Z');
  });

  it('turns a stored board back into board_apply input', () => {
    expect(applyInput({ id: 'a', title: 'T', columns: 12, sections: [], createdAt: 'x', updatedAt: 'y', version: 3, cards: [{ id: 'c', title: 'C', updatedAt: 'z', content: { type: 'kpi', value: 1 } }] })).toEqual({
      title: 'T',
      columns: 12,
      sections: [],
      cards: [{ id: 'c', title: 'C', content: { type: 'kpi', value: 1 } }],
    });
    expect(applyInput({ id: 'a', title: 'T' })).toEqual({ title: 'T', cards: [] });
  });

  it('loads the repository schema without a build when it can', async () => {
    expect(await loadBoardSchema(path.resolve('missing.ts'))).toBeNull();
    const bad = path.join(h.work, 'bad.ts');
    await writeFile(bad, 'export const Board = ;');
    expect(await loadBoardSchema(bad)).toBeNull();
    const empty = path.join(h.work, 'empty.mjs');
    await writeFile(empty, 'export const x = 1;');
    expect(await loadBoardSchema(empty)).toBeNull();
    const schema = await loadBoardSchema();
    expect(schema?.safeParse).toBeTypeOf('function');
  });

  it('loads the schema under plain Node, as the CLI does', () => {
    // Vitest resolves extensionless imports that Node's type stripping does not: check with a real node process.
    const script = "import('./scripts/lib/backup.mjs').then(async (m) => console.log((await m.loadBoardSchema()) ? 'loaded' : 'null'))";
    expect(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }).trim()).toBe('loaded');
  });
});
