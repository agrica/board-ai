import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import * as z from 'zod';
import { Id } from '@/lib/board/schema';
import { issues } from '@/lib/zod-issues';
import { allowedBy, parseHostEntry, scrubUrl, type HostEntry } from './net';
import { isWindows } from '@/lib/platform';

/**
 * Local automation config (sources.json). Written by the user only: no MCP tool can create or
 * change it, so a model can never point the server at a file or make it poll something new.
 * The runner is opt-in by existence of this file.
 */

export const METRICS = ['cpu', 'memory', 'disks', 'uptime', 'load'] as const;
export const PARSERS = ['json', 'text', 'tail', 'junit', 'csv'] as const;
export const HTTP_PARSERS = ['json', 'text', 'csv'] as const;
export const ENCODINGS = ['utf8', 'latin1', 'utf16le'] as const;

const Target = { board: Id, card: Id };
const Threshold = z.number().finite();

export const SystemSource = z.strictObject({
  ...Target,
  metric: z.enum(METRICS),
  every: z.number().int().min(5).max(3600).describe('Seconds between two readings.'),
  keep: z.number().int().min(1).max(500).optional().describe('Sparkline length kept on a kpi card (default 60).'),
  warnAt: Threshold.optional(),
  errorAt: Threshold.optional(),
  paths: z.array(z.string().min(1)).min(1).max(6).optional().describe('Mount points or drives read by the "disks" metric (default: the root of the working directory).'),
}).superRefine((s, ctx) => {
  if (s.warnAt !== undefined && s.errorAt !== undefined && s.warnAt >= s.errorAt) {
    ctx.addIssue({ code: 'custom', path: ['errorAt'], message: `errorAt (${s.errorAt}) must be greater than warnAt (${s.warnAt}).` });
  }
  if (s.paths && s.metric !== 'disks') ctx.addIssue({ code: 'custom', path: ['paths'], message: 'paths only applies to the "disks" metric.' });
});

const Select = z.string().min(1).max(200).optional().describe('json: dotted path into the document, e.g. "totals.coverage" or "items.0"; csv: the column whose last value a kpi shows.');
const Into = z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/).max(64).optional().describe('Content field that receives the value (default depends on the card type).');
const Column = z.string().min(1).max(64);
/** CSV options, shared by file and HTTP sources; refused on any other parser. */
const CsvFields = {
  delimiter: z.string().length(1).refine((d) => !['"', '\n', '\r'].includes(d), 'A delimiter cannot be a quote or a line break.').optional().describe('Field separator (default ",").'),
  header: z.boolean().optional().describe('Whether the first row names the columns (default true; otherwise col1, col2...).'),
  columns: z.array(Column).min(1).max(20).optional().describe('Columns kept, in this order.'),
  groupBy: Column.optional().describe('Rows with the same value in this column become one row.'),
  sum: z.array(Column).min(1).max(20).optional().describe('Columns added up within a group (needs groupBy); other columns keep the last value.'),
  last: z.number().int().min(1).max(2000).optional().describe('Keep only the last N rows.'),
  decimal: z.enum(['.', ',']).optional().describe('Decimal separator of numbers (default ".").'),
  encoding: z.enum(ENCODINGS).optional().describe('Text encoding of the file (default utf8).'),
};
const CSV_KEYS = Object.keys(CsvFields) as (keyof typeof CsvFields)[];

function csvOnly(s: { parse: string; groupBy?: string; sum?: string[] } & Record<string, unknown>, ctx: z.RefinementCtx) {
  for (const key of CSV_KEYS) {
    if (s[key] !== undefined && s.parse !== 'csv') ctx.addIssue({ code: 'custom', path: [key], message: `${key} only applies to parse "csv".` });
  }
  if (s.sum && !s.groupBy) ctx.addIssue({ code: 'custom', path: ['sum'], message: 'sum needs groupBy.' });
}

export const FileSource = z.strictObject({
  ...Target,
  file: z.string().min(1).describe('Path of the file, absolute or relative to sources.json; must be inside one of "roots".'),
  parse: z.enum(PARSERS),
  select: Select,
  into: Into,
  lines: z.number().int().min(1).max(2000).optional().describe('Number of lines kept by "tail" (default 50).'),
  ...CsvFields,
}).superRefine((s, ctx) => {
  if (s.select && s.parse !== 'json' && s.parse !== 'csv') ctx.addIssue({ code: 'custom', path: ['select'], message: 'select only applies to parse "json" or "csv".' });
  if (s.lines && s.parse !== 'tail') ctx.addIssue({ code: 'custom', path: ['lines'], message: 'lines only applies to parse "tail".' });
  csvOnly(s, ctx);
});

/** Header names a source may not set: they belong to the connection, not to the request. */
const RESERVED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'keep-alive', 'proxy-authorization', 'proxy-connection']);

export const HttpSource = z.strictObject({
  ...Target,
  url: z.string().min(1).max(2048).describe('http(s) URL on one of the "hosts"; fetched with GET only, redirects not followed.'),
  every: z.number().int().min(15).max(86_400).describe('Seconds between two requests (15 s to a day).'),
  parse: z.enum(HTTP_PARSERS),
  select: Select,
  into: Into,
  timeout: z.number().int().min(1).max(30).optional().describe('Seconds before the request is abandoned (default 10).'),
  maxBytes: z.number().int().min(1).max(5 * 1024 * 1024).optional().describe('Largest response body accepted (default 1 MB).'),
  auth: z
    .strictObject({
      header: z
        .string()
        .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/, 'Use a header name such as "Authorization".')
        .refine((h) => !RESERVED_HEADERS.has(h.toLowerCase()), 'This header is set by the connection itself.'),
      env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'Use the name of an environment variable, never the secret itself.'),
      prefix: z.string().max(32).regex(/^[^\r\n]*$/).optional().describe('Text put before the secret, e.g. "Bearer ".'),
    })
    .optional()
    .describe('A header whose value is read from an environment variable at each request.'),
  ...CsvFields,
}).superRefine((s, ctx) => {
  if (s.select && s.parse === 'text') ctx.addIssue({ code: 'custom', path: ['select'], message: 'select only applies to parse "json" or "csv".' });
  csvOnly(s, ctx);
  let url: URL;
  try {
    url = new URL(s.url);
  } catch {
    ctx.addIssue({ code: 'custom', path: ['url'], message: 'Not a valid URL.' });
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') ctx.addIssue({ code: 'custom', path: ['url'], message: 'Only http and https URLs are allowed.' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', path: ['url'], message: 'Credentials in the URL are not allowed: use "auth" with an environment variable.' });
});

export const HttpSection = z.strictObject({
  hosts: z.array(z.string().min(1).max(260)).min(1).max(50).describe('Hosts HTTP sources may reach: private or loopback addresses and local names, optionally with :port.'),
  sources: z.array(HttpSource).max(50),
}).superRefine((s, ctx) => {
  const hosts: HostEntry[] = [];
  s.hosts.forEach((entry, i) => {
    try {
      hosts.push(parseHostEntry(entry));
    } catch (error) {
      ctx.addIssue({ code: 'custom', path: ['hosts', i], message: (error as Error).message });
    }
  });
  s.sources.forEach((source, i) => {
    if (!URL.canParse(source.url)) return; // reported by the source itself
    if (!allowedBy(new URL(source.url), hosts)) {
      ctx.addIssue({ code: 'custom', path: ['sources', i, 'url'], message: `${scrubUrl(source.url)} is not on one of "hosts".` });
    }
  });
});

export const BackupConfig = z.strictObject({
  dir: z.string().min(1).describe('Folder that receives the backups, absolute or relative to sources.json; outside the boards folder.'),
  every: z.number().int().min(3600).max(604_800).optional().describe('Seconds between two backups (an hour to a week, default 86400: one a day).'),
  keep: z.number().int().min(1).max(100).optional().describe('Backups kept in the folder, the oldest removed first (default 7).'),
  history: z.boolean().optional().describe('Also copy the history database (default false).'),
});

export const SourcesConfig = z.strictObject({
  system: z.array(SystemSource).max(50).optional(),
  files: z.array(FileSource).max(50).optional(),
  roots: z.array(z.string().min(1)).max(20).optional(),
  http: HttpSection.optional(),
  backup: BackupConfig.optional(),
});

export type SystemSourceT = z.infer<typeof SystemSource>;
export type FileSourceT = z.infer<typeof FileSource>;
export type SourcesConfigT = z.infer<typeof SourcesConfig>;
export type HttpSourceT = z.infer<typeof HttpSource>;
export type BackupConfigT = z.infer<typeof BackupConfig>;

/** An HTTP source with its allow-list, which the request checks again on every resolved address. */
export interface ResolvedHttp extends HttpSourceT {
  hosts: HostEntry[];
  /** The URL without query string or credentials: what logs and cards show. */
  display: string;
}

export interface ResolvedBackup {
  dir: string;
  every: number;
  keep: number;
  history: boolean;
}

export const BACKUP_DEFAULTS = { every: 86_400, keep: 7 } as const;

/** A file source whose path was resolved and found inside a declared root. */
export interface ResolvedFile extends FileSourceT {
  path: string;
  root: string;
  /** Path relative to its root: what errors show, so the local folder layout stays out of the page. */
  display: string;
}

export interface LoadedSources {
  file: string;
  system: SystemSourceT[];
  files: ResolvedFile[];
  roots: string[];
  /** Optional so configs built by hand (tests, older callers) stay valid. */
  http?: ResolvedHttp[];
  backup?: ResolvedBackup | null;
  /** Entries left out (a file outside every root); the rest still runs. */
  rejected: string[];
}

export class SourcesConfigError extends Error {}

/**
 * BOARD_SOURCES, or ./data/sources.json from the working directory. Not derived from
 * BOARD_DATA_DIR: that folder's parent may be shared (/tmp), where anyone could plant a config
 * that copies the server user's files onto a board.
 */
export function sourcesFile(env: Record<string, string | undefined> = process.env, cwd: string = process.cwd()): string {
  return path.resolve(/*turbopackIgnore: true*/ env.BOARD_SOURCES || path.join(/*turbopackIgnore: true*/ cwd, 'data', 'sources.json'));
}

/**
 * Why a config file must not be trusted, or null. sources.json decides which local files get
 * copied onto a board, so on POSIX it must belong to the server user and be writable by them only.
 */
export function untrusted(info: { uid: number; mode: number }, uid: number | undefined): string | null {
  if (uid !== undefined && info.uid !== uid) return 'it belongs to another user';
  if (info.mode & 0o022) return 'group or others can write to it';
  return null;
}

/** True when target is strictly below root. path.win32.relative already compares case-insensitively. */
export function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Reads and validates the config. Null when the file does not exist (the feature is off). */
export async function loadSources(file: string, dataDir?: string): Promise<LoadedSources | null> {
  let raw: string;
  try {
    raw = await readFile(/*turbopackIgnore: true*/ file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new SourcesConfigError(`cannot read ${path.basename(file)}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    throw new SourcesConfigError(`${path.basename(file)} is not valid JSON: ${(error as Error).message}`);
  }
  // Windows has no POSIX owner or mode bits worth checking: its ACLs guard the file instead.
  if (!isWindows()) {
    const reason = untrusted(await stat(/*turbopackIgnore: true*/ file), process.getuid?.());
    if (reason) throw new SourcesConfigError(`${path.basename(file)} ignored: ${reason}`);
  }
  const parsed = SourcesConfig.safeParse(json);
  if (!parsed.success) throw new SourcesConfigError(`${path.basename(file)} is invalid: ${issues(parsed.error)}`);

  const base = path.dirname(file);
  const roots = (parsed.data.roots ?? []).map((r) => path.resolve(/*turbopackIgnore: true*/ base, r));
  const rejected: string[] = [];
  const files: ResolvedFile[] = [];
  for (const [i, entry] of (parsed.data.files ?? []).entries()) {
    const target = path.resolve(/*turbopackIgnore: true*/ base, entry.file);
    const root = roots.find((r) => isInside(r, target));
    if (!root) {
      rejected.push(`files.${i} (${entry.board}/${entry.card}): "${entry.file}" is not inside any of "roots"`);
      continue;
    }
    // A board file as a source would rewrite itself on every change: an endless loop.
    if (dataDir && (isInside(dataDir, target) || path.relative(dataDir, target) === '')) {
      rejected.push(`files.${i} (${entry.board}/${entry.card}): "${entry.file}" is inside the boards folder`);
      continue;
    }
    files.push({ ...entry, path: target, root, display: path.relative(root, target).split(path.sep).join('/') });
  }
  const hosts = (parsed.data.http?.hosts ?? []).map(parseHostEntry);
  const http = (parsed.data.http?.sources ?? []).map((s) => ({ ...s, hosts, display: scrubUrl(s.url) }));
  let backup: ResolvedBackup | null = null;
  if (parsed.data.backup) {
    const dir = path.resolve(/*turbopackIgnore: true*/ base, parsed.data.backup.dir);
    // Backups inside the boards folder would be read as boards; refusing beats a silent loop.
    if (dataDir && (isInside(dataDir, dir) || path.relative(dataDir, dir) === '' || isInside(dir, dataDir))) {
      throw new SourcesConfigError(`${path.basename(file)} is invalid: backup.dir must be outside the boards folder (and not contain it)`);
    }
    backup = { dir, every: parsed.data.backup.every ?? BACKUP_DEFAULTS.every, keep: parsed.data.backup.keep ?? BACKUP_DEFAULTS.keep, history: parsed.data.backup.history ?? false };
  }
  return { file, system: parsed.data.system ?? [], files, roots, http, backup, rejected };
}