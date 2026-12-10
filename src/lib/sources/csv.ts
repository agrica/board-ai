/**
 * CSV reading for sources.json, without a dependency: an RFC 4180 parser (quoted fields, doubled
 * quotes, line breaks inside quotes, CRLF or LF) and the few shaping steps a card needs
 * (column choice, grouping with sums, the last rows). The same parser lives in scripts/lib/csv.mjs
 * for the CLI, which must run with node alone; keep both in step.
 */

export type CsvCell = string | number | null;
export type CsvRecord = Record<string, CsvCell>;

export class CsvError extends Error {}

/** Splits CSV text into rows of raw strings. A BOM is dropped; empty lines add no row. */
export function parseCsv(text: string, delimiter = ','): string[][] {
  if (delimiter.length !== 1 || delimiter === '"' || delimiter === '\n' || delimiter === '\r') throw new CsvError(`invalid delimiter "${delimiter}"`);
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  // Whether the current row holds anything yet: an empty line is skipped rather than read as [''].
  let started = false;
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (input[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      quoted = true;
      started = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
      started = true;
    } else if (ch === '\r' || ch === '\n') {
      if (started) {
        row.push(field);
        rows.push(row);
      }
      row = [];
      field = '';
      started = false;
      if (ch === '\r' && input[i + 1] === '\n') i++;
    } else {
      field += ch;
      started = true;
    }
    i++;
  }
  if (quoted) throw new CsvError('unterminated quoted field');
  if (started) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/**
 * A cell as a number when it reads as one with the given decimal separator ("1 234,5" with ","),
 * null when empty, otherwise the trimmed text. Thousands separators are spaces (\s covers the
 * no-break ones spreadsheets write) or, with a "," decimal, dots before three digits.
 */
export function toCell(raw: string, decimal: '.' | ',' = '.'): CsvCell {
  const text = raw.trim();
  if (text === '') return null;
  let normalized = text.replace(/\s/g, '');
  if (decimal === ',') normalized = normalized.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(normalized)) return Number(normalized);
  return text;
}

export interface CsvShape {
  delimiter?: string;
  /** First row names the columns (default true); without it columns are named col1, col2... */
  header?: boolean;
  /** Columns kept, in this order (default: all). */
  columns?: string[];
  decimal?: '.' | ',';
  /** Rows sharing this column's value become one: the "sum" columns are added up, the others keep the last value. */
  groupBy?: string;
  sum?: string[];
  /** Keep only the last N rows (after grouping). */
  last?: number;
}

export interface CsvTable {
  columns: string[];
  rows: CsvRecord[];
}

/** Parses and shapes CSV text into records keyed by column name. */
export function readCsv(text: string, shape: CsvShape = {}): CsvTable {
  const raw = parseCsv(text, shape.delimiter ?? ',');
  const header = shape.header ?? true;
  if (header && raw.length === 0) throw new CsvError('the file is empty (no header row)');
  // A loop, not Math.max(...rows): spreading every row as an argument overflows the stack from
  // about 120k rows, well under the 5 MB a file source may hold.
  let width = 0;
  for (const r of raw) if (r.length > width) width = r.length;
  const names = header ? raw[0]!.map((h, i) => h.trim() || `col${i + 1}`) : Array.from({ length: width }, (_, i) => `col${i + 1}`);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new CsvError(`duplicate column "${dup}"`);
  const wanted = shape.columns ?? names;
  for (const name of [...wanted, ...(shape.groupBy ? [shape.groupBy] : []), ...(shape.sum ?? [])]) {
    if (!names.includes(name)) throw new CsvError(`no column "${name}" (columns: ${names.join(', ')})`);
  }
  const decimal = shape.decimal ?? '.';
  let rows: CsvRecord[] = (header ? raw.slice(1) : raw).map((cells) => Object.fromEntries(names.map((n, i) => [n, toCell(cells[i] ?? '', decimal)])));

  if (shape.groupBy) {
    const key = shape.groupBy;
    const sums = new Set(shape.sum ?? []);
    const groups = new Map<string, CsvRecord>();
    for (const row of rows) {
      for (const name of sums) {
        const value = row[name];
        if (typeof value === 'string') throw new CsvError(`column "${name}" holds "${value}", which is not a number to sum`);
      }
      const id = String(row[key] ?? '');
      const current = groups.get(id);
      if (!current) {
        groups.set(id, { ...row });
        continue;
      }
      for (const name of names) {
        if (!sums.has(name)) current[name] = row[name] ?? null;
        else if (typeof row[name] === 'number') current[name] = ((current[name] as number | null) ?? 0) + (row[name] as number);
      }
    }
    rows = [...groups.values()];
  }
  if (shape.last !== undefined) rows = rows.slice(-shape.last);
  if (shape.columns) rows = rows.map((row) => Object.fromEntries(wanted.map((n) => [n, row[n] ?? null])));
  return { columns: [...wanted], rows };
}
