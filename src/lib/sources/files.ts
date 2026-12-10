import { open, readFile, realpath, stat } from 'node:fs/promises';
import { isInside, type ResolvedFile } from './config';
import { CsvError, readCsv, type CsvShape, type CsvTable } from './csv';
import { SourceError } from './system';

/** Whole-file parsers read at most this much: a board card has no use for a bigger document. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024;
/** tail reads only the end of the file, so a growing log of any size stays cheap. */
const TAIL_BYTES = 1024 * 1024;
export const DEFAULT_TAIL_LINES = 50;

export interface JunitCase {
  name: string;
  classname?: string;
  message?: string;
}

export interface JunitSummary {
  tests: number;
  passed: number;
  failures: number;
  errors: number;
  skipped: number;
  failed: JunitCase[];
}

export type FileReading =
  | { kind: 'json'; value: unknown }
  | { kind: 'text'; value: string }
  | { kind: 'tail'; lines: string[] }
  | { kind: 'junit'; summary: JunitSummary }
  | { kind: 'csv'; table: CsvTable; column: string | undefined };

function fsError(source: ResolvedFile, error: unknown): SourceError {
  const code = (error as NodeJS.ErrnoException).code;
  // The configured relative name, never the absolute path: the message ends up on the page.
  if (code === 'ENOENT') return new SourceError(`file not found: ${source.display}`);
  return new SourceError(`cannot read ${source.display}: ${code ?? (error as Error).message}`);
}

/**
 * Resolves symlinks before reading, so a link placed inside a root cannot expose a file outside it.
 */
async function checkedPath(source: ResolvedFile): Promise<string> {
  let real: string;
  let realRoot: string;
  try {
    [real, realRoot] = await Promise.all([realpath(/*turbopackIgnore: true*/ source.path), realpath(/*turbopackIgnore: true*/ source.root)]);
  } catch (error) {
    throw fsError(source, error);
  }
  if (!isInside(realRoot, real)) throw new SourceError(`${source.display} resolves outside its root`);
  return real;
}

async function readWhole(source: ResolvedFile, encoding: BufferEncoding = 'utf8'): Promise<string> {
  const file = await checkedPath(source);
  try {
    const info = await stat(/*turbopackIgnore: true*/ file);
    if (!info.isFile()) throw new SourceError(`${source.display} is not a file`);
    if (info.size > MAX_FILE_BYTES) throw new SourceError(`${source.display} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`);
    return await readFile(/*turbopackIgnore: true*/ file, encoding);
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw fsError(source, error);
  }
}

export async function tailLines(source: ResolvedFile, count: number): Promise<string[]> {
  const file = await checkedPath(source);
  let text: string;
  let partial: boolean;
  try {
    const handle = await open(/*turbopackIgnore: true*/ file, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new SourceError(`${source.display} is not a file`);
      const { size } = info;
      const length = Math.min(size, TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      text = buffer.toString('utf8');
      partial = length < size;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw fsError(source, error);
  }
  const lines = text.split(/\r?\n/);
  if (partial) lines.shift(); // cut in the middle of a line
  if (lines.at(-1) === '') lines.pop();
  return lines.slice(-count);
}

/** Follows a dotted path ("a.b.0.c") through objects and arrays. */
export function select(value: unknown, dotted: string): unknown {
  let current = value;
  for (const key of dotted.split('.')) {
    if (current !== null && typeof current === 'object' && Object.hasOwn(current, key)) {
      current = (current as Record<string, unknown>)[key];
    } else {
      throw new SourceError(`select "${dotted}" matches nothing (stopped at "${key}")`);
    }
  }
  return current;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? _m),
  );
const attr = (attrs: string, name: string) => {
  const match = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(attrs);
  return match ? decode(match[2] ?? match[3] ?? '') : undefined;
};

/**
 * Reads a JUnit XML report (the format most test runners can write) with plain pattern matching:
 * only the testcase elements and their failure, error and skipped children matter here.
 */
export function parseJunit(xml: string): JunitSummary {
  const summary: JunitSummary = { tests: 0, passed: 0, failures: 0, errors: 0, skipped: 0, failed: [] };
  const cases = xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g);
  let seen = false;
  for (const [, attrs = '', body = ''] of cases) {
    seen = true;
    summary.tests++;
    const problem = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    if (problem) {
      if (problem[1] === 'failure') summary.failures++;
      else summary.errors++;
      const message = attr(problem[2] ?? '', 'message') ?? decode((problem[3] ?? '').replace(/<!\[CDATA\[|\]\]>/g, '').trim()).split('\n')[0];
      summary.failed.push({ name: attr(attrs, 'name') ?? '(sans nom)', classname: attr(attrs, 'classname'), ...(message && { message }) });
    } else if (/<skipped\b/.test(body)) {
      summary.skipped++;
    }
  }
  if (!seen && !/<testsuites?\b/.test(xml)) throw new SourceError('not a JUnit report (no testsuite element)');
  summary.passed = summary.tests - summary.failures - summary.errors - summary.skipped;
  return summary;
}

/**
 * Shapes CSV text for a card. The column a kpi shows is "select", else the last one; it is
 * resolved here so a missing column fails the read with a message naming the columns.
 */
export function csvReading(text: string, shape: CsvShape & { select?: string }, display: string): FileReading {
  let table: CsvTable;
  try {
    table = readCsv(text, shape);
  } catch (error) {
    if (error instanceof CsvError) throw new SourceError(`${display}: ${error.message}`);
    throw error;
  }
  if (shape.select && !table.columns.includes(shape.select)) {
    throw new SourceError(`${display}: no column "${shape.select}" (columns: ${table.columns.join(', ')})`);
  }
  return { kind: 'csv', table, column: shape.select ?? table.columns.at(-1) };
}

export async function readFileSource(source: ResolvedFile): Promise<FileReading> {
  switch (source.parse) {
    case 'json': {
      const raw = await readWhole(source);
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch (error) {
        throw new SourceError(`${source.display} is not valid JSON: ${(error as Error).message}`);
      }
      return { kind: 'json', value: source.select ? select(json, source.select) : json };
    }
    case 'text':
      return { kind: 'text', value: await readWhole(source) };
    case 'tail':
      return { kind: 'tail', lines: await tailLines(source, source.lines ?? DEFAULT_TAIL_LINES) };
    case 'junit':
      return { kind: 'junit', summary: parseJunit(await readWhole(source)) };
    case 'csv':
      return csvReading(await readWhole(source, source.encoding ?? 'utf8'), source, source.display);
  }
}
