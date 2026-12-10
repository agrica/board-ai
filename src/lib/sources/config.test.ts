import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isInside, loadSources, sourcesFile, SourcesConfigError, untrusted } from './config';

let dir: string;
const file = () => path.join(dir, 'sources.json');
const save = (data: unknown) => writeFile(file(), typeof data === 'string' ? data : JSON.stringify(data), 'utf8');

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'board-sources-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('sourcesFile', () => {
  it('defaults to ./data/sources.json from the working directory, whatever BOARD_DATA_DIR says', () => {
    expect(sourcesFile({ BOARD_DATA_DIR: path.join(tmpdir(), 'boards') }, dir)).toBe(path.join(dir, 'data', 'sources.json'));
    // An empty variable, as some launchers pass, counts as unset.
    expect(sourcesFile({ BOARD_SOURCES: '' }, dir)).toBe(path.join(dir, 'data', 'sources.json'));
    expect(sourcesFile({ BOARD_SOURCES: path.join(dir, 'custom.json') }, '/ignored')).toBe(path.join(dir, 'custom.json'));
  });

  it('reads process.env and the working directory by default', () => {
    vi.stubEnv('BOARD_SOURCES', path.join(dir, 'env.json'));
    expect(sourcesFile()).toBe(path.join(dir, 'env.json'));
  });
});

describe('untrusted', () => {
  it('refuses a config owned by someone else or writable by group or others', () => {
    expect(untrusted({ uid: 1000, mode: 0o100644 }, 1000)).toBeNull();
    expect(untrusted({ uid: 1000, mode: 0o100600 }, undefined)).toBeNull();
    expect(untrusted({ uid: 0, mode: 0o100644 }, 1000)).toBe('it belongs to another user');
    expect(untrusted({ uid: 1000, mode: 0o100664 }, 1000)).toBe('group or others can write to it');
    expect(untrusted({ uid: 1000, mode: 0o100646 }, 1000)).toBe('group or others can write to it');
  });

  it.skipIf(process.platform === 'win32')('keeps loadSources from reading a world-writable config', async () => {
    await save({});
    await chmod(file(), 0o666);
    await expect(loadSources(file())).rejects.toThrow('sources.json ignored: group or others can write to it');
  });
});

describe('isInside', () => {
  it('accepts only paths strictly below the root', () => {
    const root = path.join(dir, 'root');
    expect(isInside(root, path.join(root, 'a', 'b.json'))).toBe(true);
    expect(isInside(root, root)).toBe(false);
    expect(isInside(root, path.join(root, '..', 'x.json'))).toBe(false);
    expect(isInside(root, path.join(dir, 'rootish', 'x.json'))).toBe(false);
    expect(isInside(root, path.join(root, '..notparent'))).toBe(true);
  });
});

describe('loadSources', () => {
  it('is off when the file does not exist', async () => {
    expect(await loadSources(file())).toBeNull();
  });

  it('rejects unreadable, malformed and invalid configs', async () => {
    await expect(loadSources(dir)).rejects.toThrow(SourcesConfigError);
    await save('{ nope');
    await expect(loadSources(file())).rejects.toThrow('sources.json is not valid JSON');
    await save({ system: [{ board: 'b', card: 'c', metric: 'cpu', every: 1 }] });
    await expect(loadSources(file())).rejects.toThrow('system.0.every');
    await save({ system: [{ board: 'b', card: 'c', metric: 'cpu', every: 5, warnAt: 90, errorAt: 80 }] });
    await expect(loadSources(file())).rejects.toThrow('errorAt (80) must be greater than warnAt (90)');
    await save({ system: [{ board: 'b', card: 'c', metric: 'cpu', every: 5, paths: ['/'] }] });
    await expect(loadSources(file())).rejects.toThrow('paths only applies');
    await save({ files: [{ board: 'b', card: 'c', file: 'a.txt', parse: 'text', select: 'a' }] });
    await expect(loadSources(file())).rejects.toThrow('select only applies');
    await save({ files: [{ board: 'b', card: 'c', file: 'a.txt', parse: 'json', lines: 3 }] });
    await expect(loadSources(file())).rejects.toThrow('lines only applies');
    await save({ commands: ['rm -rf /'] });
    await expect(loadSources(file())).rejects.toThrow('commands');
  });

  it('resolves paths against the config folder and drops files outside every root', async () => {
    await save({
      roots: ['reports'],
      system: [{ board: 'b', card: 'cpu', metric: 'cpu', every: 5 }],
      files: [
        { board: 'b', card: 'ok', file: 'reports/sub/junit.xml', parse: 'junit' },
        { board: 'b', card: 'escape', file: 'reports/../secret.txt', parse: 'text' },
        { board: 'b', card: 'abs', file: path.join(tmpdir(), 'elsewhere.txt'), parse: 'text' },
      ],
    });
    const loaded = await loadSources(file());
    expect(loaded?.roots).toEqual([path.join(dir, 'reports')]);
    expect(loaded?.system).toHaveLength(1);
    expect(loaded?.files.map((f) => [f.card, f.path, f.display])).toEqual([['ok', path.join(dir, 'reports', 'sub', 'junit.xml'), 'sub/junit.xml']]);
    expect(loaded?.rejected).toHaveLength(2);
    expect(loaded?.rejected[0]).toContain('files.1 (b/escape)');
  });

  it('refuses a board file as a source, which would rewrite itself forever', async () => {
    await save({ roots: ['.'], files: [{ board: 'b', card: 'c', file: 'boards/b.json', parse: 'json' }] });
    const loaded = await loadSources(file(), path.join(dir, 'boards'));
    expect(loaded?.files).toEqual([]);
    expect(loaded?.rejected[0]).toContain('inside the boards folder');
  });

  it('accepts an empty config', async () => {
    await save({});
    expect(await loadSources(file())).toMatchObject({ system: [], files: [], roots: [], rejected: [] });
  });
});
