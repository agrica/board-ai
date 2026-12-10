import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FileSourceT, ResolvedFile } from './config';
import { MAX_FILE_BYTES, parseJunit, readFileSource, select, tailLines } from './files';

let dir: string;
let root: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'board-files-'));
  root = path.join(dir, 'root');
  await mkdir(root);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function source(name: string, over: Partial<FileSourceT> = {}): ResolvedFile {
  return { board: 'b', card: 'c', file: name, parse: 'text', ...over, path: path.join(root, name), root, display: name };
}

const JUNIT = `<?xml version="1.0"?>
<testsuites>
  <testsuite name="store" tests="5">
    <testcase name="writes" classname="store"/>
    <testcase name="reads & caches" classname="store"><failure message="expected 1 < 2">trace</failure></testcase>
    <testcase name='crashes' classname="store"><error><![CDATA[TypeError: boom
    at x]]></error></testcase>
    <testcase name="later" classname="store"><skipped/></testcase>
    <testcase classname="store"><failure/></testcase>
  </testsuite>
</testsuites>`;

describe('parseJunit', () => {
  it('counts passed, failed, errored and skipped cases and names the failures', () => {
    const summary = parseJunit(JUNIT);
    expect(summary).toMatchObject({ tests: 5, passed: 1, failures: 2, errors: 1, skipped: 1 });
    expect(summary.failed).toEqual([
      { name: 'reads & caches', classname: 'store', message: 'expected 1 < 2' },
      { name: 'crashes', classname: 'store', message: 'TypeError: boom' },
      { name: '(sans nom)', classname: 'store' },
    ]);
  });

  it('decodes numeric entities and accepts an empty suite', () => {
    expect(parseJunit('<testsuite><testcase name="a&#233;&#x21;"><failure message="x"/></testcase></testsuite>').failed[0]?.name).toBe('aé!');
    expect(parseJunit('<testsuites/>')).toMatchObject({ tests: 0, passed: 0 });
  });

  it('rejects a document that is not a JUnit report', () => {
    expect(() => parseJunit('<html></html>')).toThrow('not a JUnit report');
  });
});

describe('select', () => {
  it('follows objects and array indexes', () => {
    expect(select({ a: { b: [{ c: 3 }] } }, 'a.b.0.c')).toBe(3);
    expect(() => select({ a: 1 }, 'a.b')).toThrow('select "a.b" matches nothing (stopped at "b")');
    expect(() => select({ a: null }, 'a.b')).toThrow('matches nothing');
  });
});

describe('readFileSource', () => {
  it('reads JSON, optionally narrowed by select', async () => {
    await writeFile(path.join(root, 'cov.json'), JSON.stringify({ total: { lines: { pct: 96.5 } } }));
    expect(await readFileSource(source('cov.json', { parse: 'json', select: 'total.lines.pct' }))).toEqual({ kind: 'json', value: 96.5 });
    expect(await readFileSource(source('cov.json', { parse: 'json' }))).toMatchObject({ kind: 'json', value: { total: {} } });
    await writeFile(path.join(root, 'bad.json'), '{');
    await expect(readFileSource(source('bad.json', { parse: 'json' }))).rejects.toThrow('bad.json is not valid JSON');
  });

  it('reads text and JUnit reports', async () => {
    await writeFile(path.join(root, 'notes.md'), '# Hi');
    expect(await readFileSource(source('notes.md'))).toEqual({ kind: 'text', value: '# Hi' });
    await writeFile(path.join(root, 'junit.xml'), JUNIT);
    expect(await readFileSource(source('junit.xml', { parse: 'junit' }))).toMatchObject({ kind: 'junit', summary: { tests: 5 } });
  });

  it('keeps the last lines of a file, 50 by default', async () => {
    const lines = Array.from({ length: 80 }, (_, i) => `line ${i}`);
    await writeFile(path.join(root, 'app.log'), `${lines.join('\r\n')}\r\n`);
    const tail = await readFileSource(source('app.log', { parse: 'tail' }));
    expect(tail).toEqual({ kind: 'tail', lines: lines.slice(-50) });
    expect(await readFileSource(source('app.log', { parse: 'tail', lines: 2 }))).toEqual({ kind: 'tail', lines: ['line 78', 'line 79'] });
  });

  it('reads only the end of a big log and drops the cut first line', async () => {
    const line = 'x'.repeat(1023);
    await writeFile(path.join(root, 'big.log'), `${`${line}\n`.repeat(1100)}last`);
    const lines = await tailLines(source('big.log', { parse: 'tail' }), 5000);
    expect(lines.at(-1)).toBe('last');
    expect(lines.every((l) => l === line || l === 'last')).toBe(true);
    expect(lines.length).toBeLessThan(1100);
  });

  it('names the file by its relative path in errors', async () => {
    await expect(readFileSource(source('missing.txt'))).rejects.toThrow(/^file not found: missing\.txt$/);
    await expect(readFileSource(source('missing.log', { parse: 'tail' }))).rejects.toThrow('file not found: missing.log');
    await mkdir(path.join(root, 'folder'));
    await expect(readFileSource(source('folder'))).rejects.toThrow('folder is not a file');
    // Windows opens a folder, POSIX refuses it: either way it is not read as a log.
    await expect(tailLines(source('folder'), 5)).rejects.toThrow(/folder is not a file|cannot read folder/);
  });

  it('refuses files too big to show', async () => {
    await writeFile(path.join(root, 'huge.txt'), Buffer.alloc(MAX_FILE_BYTES + 1, 97));
    await expect(readFileSource(source('huge.txt'))).rejects.toThrow('larger than 5 MB');
  });

  it('refuses a folder junction inside the root that leads outside it', async () => {
    await mkdir(path.join(dir, 'outside'));
    await writeFile(path.join(dir, 'outside', 'secret.txt'), 'secret');
    // A junction needs no privilege on Windows; elsewhere the type is ignored and a symlink is made.
    await symlink(path.join(dir, 'outside'), path.join(root, 'linked'), 'junction');
    await expect(readFileSource(source(path.join('linked', 'secret.txt')))).rejects.toThrow('resolves outside its root');
  });

  it('refuses a link inside the root that points outside it', async (ctx) => {
    await writeFile(path.join(dir, 'secret.txt'), 'secret');
    try {
      await symlink(path.join(dir, 'secret.txt'), path.join(root, 'link.txt'), 'file');
    } catch {
      ctx.skip(); // creating symlinks needs a privilege on Windows
    }
    await expect(readFileSource(source('link.txt'))).rejects.toThrow('link.txt resolves outside its root');
  });
});
