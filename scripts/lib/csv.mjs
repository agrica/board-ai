/**
 * CSV parsing for the CLI (import-csv), without a dependency: an RFC 4180 parser and the shaping
 * steps of sources.json. A plain-JavaScript copy of src/lib/sources/csv.ts, which the server uses;
 * keep both in step (the tests run the same cases against each).
 */

export class CsvError extends Error {}

/** Splits CSV text into rows of raw strings. A BOM is dropped; empty lines add no row. */
export function parseCsv(text, delimiter = ',') {
  if (delimiter.length !== 1 || delimiter === '"' || delimiter === '\n' || delimiter === '\r') throw new CsvError(`invalid delimiter "${delimiter}"`);
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  // Whether the current row holds anything yet: an empty line is skipped rather than read as [''].
  let started = false;
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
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
export function toCell(raw, decimal = '.') {
  const text = raw.trim();
  if (text === '') return null;
  let normalized = text.replace(/\s/g, '');
  if (decimal === ',') normalized = normalized.replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(normalized)) return Number(normalized);
  return text;
}

/**
 * Parses and shapes CSV text into records keyed by column name.
 * shape: { delimiter, header (default true), columns, decimal ('.' or ','), groupBy, sum, last }
 */
export function readCsv(text, shape = {}) {
  const raw = parseCsv(text, shape.delimiter ?? ',');
  const header = shape.header ?? true;
  if (header && raw.length === 0) throw new CsvError('the file is empty (no header row)');
  // A loop, not Math.max(...rows): spreading every row as an argument overflows the stack from
  // about 120k rows, and import-csv has no size cap.
  let width = 0;
  for (const r of raw) if (r.length > width) width = r.length;
  const names = header ? raw[0].map((h, i) => h.trim() || `col${i + 1}`) : Array.from({ length: width }, (_, i) => `col${i + 1}`);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new CsvError(`duplicate column "${dup}"`);
  const wanted = shape.columns ?? names;
  for (const name of [...wanted, ...(shape.groupBy ? [shape.groupBy] : []), ...(shape.sum ?? [])]) {
    if (!names.includes(name)) throw new CsvError(`no column "${name}" (columns: ${names.join(', ')})`);
  }
  const decimal = shape.decimal ?? '.';
  let rows = (header ? raw.slice(1) : raw).map((cells) => Object.fromEntries(names.map((n, i) => [n, toCell(cells[i] ?? '', decimal)])));

  if (shape.groupBy) {
    const key = shape.groupBy;
    const sums = new Set(shape.sum ?? []);
    const groups = new Map();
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
        else if (typeof row[name] === 'number') current[name] = (current[name] ?? 0) + row[name];
      }
    }
    rows = [...groups.values()];
  }
  if (shape.last !== undefined) rows = rows.slice(-shape.last);
  if (shape.columns) rows = rows.map((row) => Object.fromEntries(wanted.map((n) => [n, row[n] ?? null])));
  return { columns: [...wanted], rows };
}
