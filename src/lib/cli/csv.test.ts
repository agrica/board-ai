import { describe, expect, it } from 'vitest';
import * as js from '../../../scripts/lib/csv.mjs';
import * as ts from '@/lib/sources/csv';

/** The CLI keeps a plain-JavaScript copy of the server's parser: both must give the same answers. */
const CASES: [string, Record<string, unknown>][] = [
  ['a,b,c\r\n1,"x, y","say ""hi"""\r\n2,"multi\nline",\n', {}],
  ['nom;valeur\ncafé;1 234,5\nthé;', { delimiter: ';', decimal: ',' }],
  ['1,2\n3', { header: false }],
  ['d,s,v\n1,a,2\n1,b,3\n2,a,4', { groupBy: 'd', sum: ['v'], columns: ['d', 'v'] }],
  ['d,s,v\n1,a,2\n1,b,3\n2,a,4', { last: 2 }],
  [' ,b\n1,2', {}],
];

describe('CLI csv parser', () => {
  it.each(CASES)('matches the server parser on %j', (text, shape) => {
    expect(js.readCsv(text, shape)).toEqual(ts.readCsv(text, shape));
    expect(js.parseCsv(text, (shape.delimiter as string) ?? ',')).toEqual(ts.parseCsv(text, (shape.delimiter as string) ?? ','));
  });

  it('fails the same way', () => {
    for (const [text, shape] of [
      ['"open', {}],
      ['', {}],
      ['a,a\n1,2', {}],
      ['a,b\n1,2', { columns: ['c'] }],
      ['a,b\nx,y', { groupBy: 'a', sum: ['b'] }],
    ] as [string, Record<string, unknown>][]) {
      expect(() => js.readCsv(text, shape)).toThrow(String((() => { try { ts.readCsv(text, shape); } catch (e) { return (e as Error).message; } return 'no error'; })()));
    }
    expect(() => js.parseCsv('a', '"')).toThrow('invalid delimiter');
    expect(js.toCell('1.234,5', ',')).toBe(1234.5);
    expect(js.toCell('')).toBeNull();
    expect(js.parseCsv('a\rb')).toEqual([['a'], ['b']]);
  });

  it('reads files with more rows than a function takes arguments', () => {
    // import-csv has no size cap; Math.max(...rows) used to overflow the stack from about 120k rows.
    const text = 'v\n'.repeat(200_000) + '1,2\n';
    expect(js.readCsv(text, { header: false, last: 1 })).toEqual({ columns: ['col1', 'col2'], rows: [{ col1: 1, col2: 2 }] });
  });
});
