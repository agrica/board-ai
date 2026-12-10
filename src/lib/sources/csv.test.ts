import { describe, expect, it } from 'vitest';
import { CsvError, parseCsv, readCsv, toCell } from './csv';

describe('parseCsv', () => {
  it('follows RFC 4180: quotes, doubled quotes, separators and line breaks inside quotes', () => {
    expect(parseCsv('a,b,c\r\n1,"x, y","say ""hi"""\r\n2,"multi\nline",\n')).toEqual([
      ['a', 'b', 'c'],
      ['1', 'x, y', 'say "hi"'],
      ['2', 'multi\nline', ''],
    ]);
  });

  it('drops a BOM, skips empty lines, keeps a last line without a break and empty fields', () => {
    expect(parseCsv(String.fromCharCode(0xfeff) + 'a;b\n\n;2\r\n""', ';')).toEqual([['a', 'b'], ['', '2'], ['']]);
    expect(parseCsv('a;b', ';')).toEqual([['a', 'b']]);
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('a\rb')).toEqual([['a'], ['b']]);
  });

  it('keeps a quote inside an unquoted field and refuses broken input', () => {
    expect(parseCsv('5" disk,ok')).toEqual([['5" disk', 'ok']]);
    expect(() => parseCsv('"open')).toThrow(CsvError);
    expect(() => parseCsv('a', '"')).toThrow('invalid delimiter');
    expect(() => parseCsv('a', ';;')).toThrow('invalid delimiter');
  });
});

describe('toCell', () => {
  it('reads numbers with either decimal separator, empty as null, the rest as text', () => {
    expect(toCell(' 42 ')).toBe(42);
    expect(toCell('-1.5e3')).toBe(-1500);
    expect(toCell('.5')).toBe(0.5);
    expect(toCell('1 234,5', ',')).toBe(1234.5);
    expect(toCell('1.234.567,25', ',')).toBe(1234567.25);
    expect(toCell('3,14', ',')).toBe(3.14);
    expect(toCell('3,14')).toBe('3,14');
    expect(toCell('')).toBeNull();
    expect(toCell('  ')).toBeNull();
    expect(toCell('v1.2')).toBe('v1.2');
    expect(toCell('0x10')).toBe('0x10');
  });
});

describe('readCsv', () => {
  const sales = 'date,shop,amount,note\n2026-01-01,paris,10,a\n2026-01-01,lyon,5,b\n2026-01-02,paris,7,c\n2026-01-02,lyon,,d\n';

  it('builds records keyed by header, with typed cells', () => {
    expect(readCsv('n,label\n1,a\n2')).toEqual({ columns: ['n', 'label'], rows: [{ n: 1, label: 'a' }, { n: 2, label: null }] });
  });

  it('names columns without a header and blank headers', () => {
    expect(readCsv('1,2\n3', { header: false })).toEqual({ columns: ['col1', 'col2'], rows: [{ col1: 1, col2: 2 }, { col1: 3, col2: null }] });
    expect(readCsv(' ,b\n1,2').columns).toEqual(['col1', 'b']);
    expect(readCsv('', { header: false })).toEqual({ columns: [], rows: [] });
  });

  it('groups with sums, keeps the last rows and the chosen columns', () => {
    expect(readCsv(sales, { groupBy: 'date', sum: ['amount'], columns: ['date', 'amount'] }).rows).toEqual([
      { date: '2026-01-01', amount: 15 },
      { date: '2026-01-02', amount: 7 },
    ]);
    // Without sum, the last row of a group wins.
    expect(readCsv(sales, { groupBy: 'shop', columns: ['shop', 'amount'] }).rows).toEqual([
      { shop: 'paris', amount: 7 },
      { shop: 'lyon', amount: null },
    ]);
    expect(readCsv(sales, { last: 1, columns: ['note'] })).toEqual({ columns: ['note'], rows: [{ note: 'd' }] });
    expect(readCsv('k;v\na;1,5\na;2', { delimiter: ';', decimal: ',', groupBy: 'k', sum: ['v'] }).rows).toEqual([{ k: 'a', v: 3.5 }]);
    expect(readCsv('k,v\na,\na,2', { groupBy: 'k', sum: ['v'] }).rows).toEqual([{ k: 'a', v: 2 }]);
  });

  it('says which column is wrong', () => {
    expect(() => readCsv('')).toThrow('the file is empty');
    expect(() => readCsv('a,a\n1,2')).toThrow('duplicate column "a"');
    expect(() => readCsv('a,b\n1,2', { columns: ['c'] })).toThrow('no column "c" (columns: a, b)');
    expect(() => readCsv('a,b\nx,y', { groupBy: 'a', sum: ['b'] })).toThrow('column "b" holds "y", which is not a number to sum');
  });

  it('reads files with more rows than a function takes arguments', () => {
    // Math.max(...rows) used to overflow the stack from about 120k rows.
    const text = 'v\n'.repeat(200_000) + '1,2\n';
    const table = readCsv(text, { header: false, last: 1 });
    expect(table.columns).toEqual(['col1', 'col2']);
    expect(table.rows).toEqual([{ col1: 1, col2: 2 }]);
  });
});
