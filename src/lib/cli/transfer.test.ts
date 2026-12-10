import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportUrl, importPatch, rowsPath } from '../../../scripts/lib/transfer.mjs';
import { cliHarness } from './harness';

let h: Awaited<ReturnType<typeof cliHarness>>;
beforeEach(async () => {
  h = await cliHarness();
});
afterEach(async () => {
  await h.ctx.cleanup();
});

const json404 = async () => new Response(JSON.stringify({ error: 'Board "nope" does not exist.' }), { status: 404 });
const text400 = async () => new Response('card needed', { status: 400 });
const empty = async () => new Response('', { status: 500 });
const msg = async () => new Response(JSON.stringify({ message: 'm' }), { status: 403 });
const down = async () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
describe('export', () => {
  it('downloads each format to stdout or a file', async () => {
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      return new Response(url.includes('format=csv') ? 'a,b\n1,2\n' : '# Board\n');
    };
    expect(await h.run(['export', 'main'], { fetch: fetch as never })).toBe(0);
    expect(h.io.out).toBe('# Board\n');
    expect(await h.run(['export', 'main', '--format', 'csv', '--card', 'rows', '-o', 'out/rows.csv'], { fetch: fetch as never, env: { PORT: '4000' } })).toBe(0);
    expect(await readFile(path.join(h.work, 'out', 'rows.csv'), 'utf8')).toBe('a,b\n1,2\n');
    expect(urls).toEqual(['http://127.0.0.1:3333/api/boards/main/export?format=md', 'http://127.0.0.1:4000/api/boards/main/export?format=csv&card=rows']);
    expect(exportUrl('http://x', 'b', { format: 'html' })).toBe('http://x/api/boards/b/export?format=html');
    expect(exportUrl('http://x', 'b')).toBe('http://x/api/boards/b/export?format=md');
  });

  it('reports server errors, an unreachable server and bad usage', async () => {
    expect(await h.run(['export', 'nope'], { fetch: json404 as never })).toBe(1);
    expect(h.io.err).toBe('Export failed (HTTP 404): Board "nope" does not exist.\n');
    h.reset();
    expect(await h.run(['export', 'x', '--format', 'csv'], { fetch: text400 as never })).toBe(1);
    expect(h.io.err).toBe('Export failed (HTTP 400): card needed\n');
    h.reset();
    expect(await h.run(['export', 'x'], { fetch: empty as never })).toBe(1);
    expect(h.io.err).toBe('Export failed (HTTP 500)\n');
    h.reset();
    expect(await h.run(['export', 'x'], { fetch: msg as never })).toBe(1);
    expect(h.io.err).toContain(': m');
    expect(await h.run(['export', 'x'], { fetch: down as never })).toBe(3);
    expect(await h.run(['export', 'x', '--format', 'pdf'])).toBe(2);
    expect(await h.run(['export', 'Bad Id'])).toBe(2);
    expect(await h.run(['export'])).toBe(2);
    expect(await h.run(['export', 'x', '-o'])).toBe(2);
  });
});

describe('import-csv', () => {
  beforeEach(async () => {
    await h.ctx.store.putCards('data', [
      { id: 'hosts', title: 'Hôtes', content: { type: 'table', columns: [{ key: 'name', header: 'Nom' }, { key: 'cpu', header: 'CPU' }], rows: [{ name: 'nas', cpu: 1 }] } },
      { id: 'trend', title: 'Tendance', content: { type: 'chart', kind: 'line', x: 'day', series: [{ key: 'v' }], data: [] } },
      { id: 'note', title: 'Note', content: { type: 'markdown', markdown: '' } },
    ]);
  });

  it('replaces the rows of a table, or upserts them by key', async () => {
    await writeFile(path.join(h.work, 'hosts.csv'), 'name;cpu\nnas;12,5\npi;3\n');
    expect(await h.run(['import-csv', 'data', 'hosts', 'hosts.csv', '--delimiter', ';', '--decimal', ','])).toBe(0);
    expect(h.io.out).toMatch(/^2 row\(s\) imported\. /);
    const card = async (id: string) => (await h.ctx.store.getBoard('data'))?.cards.find((c) => c.id === id)?.content as Record<string, unknown>;
    expect((await card('hosts')).rows).toEqual([{ name: 'nas', cpu: 12.5 }, { name: 'pi', cpu: 3 }]);

    expect(await h.run(['import-csv', 'data', 'hosts', '-', '--key', 'name'], { stdin: async () => 'name,cpu\npi,4\nrouter,1\n' })).toBe(0);
    expect((await card('hosts')).rows).toEqual([{ name: 'nas', cpu: 12.5 }, { name: 'pi', cpu: 4 }, { name: 'router', cpu: 1 }]);

    await writeFile(path.join(h.work, 'trend.csv'), Buffer.from('day,v\nlun,1\n', 'latin1'));
    expect(await h.run(['import-csv', 'data', 'trend', 'trend.csv', '--encoding', 'latin1'])).toBe(0);
    expect((await card('trend')).data).toEqual([{ day: 'lun', v: 1 }]);
  });

  it('refuses other card types, missing cards, bad files and options', async () => {
    await writeFile(path.join(h.work, 'a.csv'), 'a,b\n1,2\n');
    expect(await h.run(['import-csv', 'data', 'note', 'a.csv'])).toBe(2);
    expect(h.io.err).toContain('is a markdown card; import-csv fills a table or a chart card');
    expect(await h.run(['import-csv', 'data', 'ghost', 'a.csv'])).toBe(1);
    expect(h.io.err).toContain('Card "ghost" is not on board "data"');
    expect(await h.run(['import-csv', 'data', 'hosts', 'a.csv', '--key', 'zzz'])).toBe(2);
    expect(h.io.err).toContain('--key "zzz" is not a column');
    expect(await h.run(['import-csv', 'data', 'hosts', '-', '--key', 'a'], { stdin: async () => 'a,b\n' })).toBe(2);
    expect(h.io.err).toContain('no rows to import');
    expect(await h.run(['import-csv', 'data', 'hosts', 'missing.csv'])).toBe(2);
    expect(await h.run(['import-csv', 'data', 'hosts', 'a.csv', '--encoding', 'ebcdic'])).toBe(2);
    expect(await h.run(['import-csv', 'data', 'hosts', 'a.csv', '--decimal', ';'])).toBe(2);
    expect(await h.run(['import-csv', 'data', 'hosts'])).toBe(2);
    h.reset();
    // The server validates the rows: a table holds at most 1000.
    const many = `a\n${Array.from({ length: 1001 }, (_, i) => i).join('\n')}\n`;
    expect(await h.run(['import-csv', 'data', 'hosts', '-'], { stdin: async () => many })).toBe(1);
    expect(h.io.err).toMatch(/1000/);
  });

  it('builds patches in chunks the server accepts', () => {
    const text = `k\n${Array.from({ length: 4500 }, (_, i) => i).join('\n')}`;
    const { patch, count } = importPatch({ card: 'c', text, type: 'chart', key: 'k' });
    expect(count).toBe(4500);
    expect(patch.ops?.map((o) => o.values.length)).toEqual([2000, 2000, 500]);
    expect(rowsPath('kpi')).toBeUndefined();
  });
});
