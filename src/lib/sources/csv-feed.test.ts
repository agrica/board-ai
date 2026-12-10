import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import type { FileSourceT, ResolvedFile } from './config';
import { csvReading, readFileSource } from './files';
import { filePatch } from './writer';

let dir: string;
let root: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'board-csv-'));
  root = path.join(dir, 'root');
  await mkdir(root);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const source = (name: string, over: Partial<FileSourceT> = {}): ResolvedFile => ({ board: 'b', card: 'c', file: name, parse: 'csv', ...over, path: path.join(root, name), root, display: name });
const card = (content: Record<string, unknown>) => ({ id: 'c', title: 'C', updatedAt: 'x', content }) as CardT;

describe('csv file sources', () => {
  it('reads a csv file in its encoding and shapes it', async () => {
    await writeFile(path.join(root, 'conso.csv'), Buffer.from('jour;pièce;kWh\nlun;séjour;1,5\nlun;cuisine;2\nmar;séjour;3\n', 'latin1'));
    const reading = await readFileSource(source('conso.csv', { delimiter: ';', decimal: ',', encoding: 'latin1', groupBy: 'jour', sum: ['kWh'], columns: ['jour', 'kWh'] }));
    expect(reading).toEqual({ kind: 'csv', table: { columns: ['jour', 'kWh'], rows: [{ jour: 'lun', kWh: 3.5 }, { jour: 'mar', kWh: 3 }] }, column: 'kWh' });
  });

  it('names the file and the problem', async () => {
    await writeFile(path.join(root, 'bad.csv'), 'a,b\n"open');
    await expect(readFileSource(source('bad.csv'))).rejects.toThrow('bad.csv: unterminated quoted field');
    expect(() => csvReading('a,b\n1,2', { columns: ['a'], select: 'b' }, 'x.csv')).toThrow('x.csv: no column "b" (columns: a)');
  });
});

describe('csv card patches', () => {
  const reading = csvReading('day,total\nmon,3\ntue,5\n', { select: 'total' }, 'x');

  it('feeds a kpi with the last value, a table with rows and a chart with data', () => {
    expect(filePatch(card({ type: 'kpi', value: 0 }), reading, {})).toEqual({ content: { value: 5 } });
    expect(filePatch(card({ type: 'table', columns: [{ key: 'day', header: 'Jour' }], rows: [] }), reading, {})).toEqual({ content: { rows: [{ day: 'mon', total: 3 }, { day: 'tue', total: 5 }] } });
    expect(filePatch(card({ type: 'chart', kind: 'bar', x: 'day', series: [{ key: 'total' }], data: [] }), reading, {})).toEqual({ content: { data: [{ day: 'mon', total: 3 }, { day: 'tue', total: 5 }] } });
  });

  it('refuses other card types and an empty last value', () => {
    expect(() => filePatch(card({ type: 'markdown', markdown: '' }), reading, {})).toThrow('cannot show CSV rows');
    expect(() => filePatch(card({ type: 'kpi', value: 0 }), csvReading('a,b\n1,', {}, 'x'), {})).toThrow('no value in column "b"');
    expect(() => filePatch(card({ type: 'kpi', value: 0 }), csvReading('', { header: false }, 'x'), {})).toThrow('no value in column ""');
  });
});
