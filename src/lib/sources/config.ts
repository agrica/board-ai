import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import * as z from 'zod';
import { Id } from '@/lib/board/schema';

/**
 * Local automation config (sources.json). Written by the user only: no MCP tool can create or
 * change it, so a model can never point the server at a file or make it poll something new.
 * The runner is opt-in by existence of this file.
 */

export const METRICS = ['cpu', 'memory', 'disks', 'uptime', 'load'] as const;
export const PARSERS = ['json', 'text', 'tail', 'junit'] as const;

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

export const FileSource = z.strictObject({
  ...Target,
  file: z.string().min(1).describe('Path of the file, absolute or relative to sources.json; must be inside one of "roots".'),
  parse: z.enum(PARSERS),
  select: z.string().min(1).max(200).optional().describe('Dotted path into the JSON document, e.g. "totals.coverage" or "items.0".'),
  into: z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*$/).max(64).optional().describe('Content field that receives the value (default depends on the card type).'),
  lines: z.number().int().min(1).max(2000).optional().describe('Number of lines kept by "tail" (default 50).'),
}).superRefine((s, ctx) => {
  if (s.select && s.parse !== 'json') ctx.addIssue({ code: 'custom', path: ['select'], message: 'select only applies to parse "json".' });
  if (s.lines && s.parse !== 'tail') ctx.addIssue({ code: 'custom', path: ['lines'], message: 'lines only applies to parse "tail".' });
});

export const SourcesConfig = z.strictObject({
  system: z.array(SystemSource).max(50).optional(),
  files: z.array(FileSource).max(50).optional(),
  roots: z.array(z.string().min(1)).max(20).optional(),
});

export type SystemSourceT = z.infer<typeof SystemSource>;
export type FileSourceT = z.infer<typeof FileSource>;
export type SourcesConfigT = z.infer<typeof SourcesConfig>;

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

const issues = (error: z.ZodError) => error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');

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
  if (process.platform !== 'win32') {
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
  return { file, system: parsed.data.system ?? [], files, roots, rejected };
}
