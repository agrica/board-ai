import 'server-only';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { DATA_DIR } from '@/lib/board/store';
import { ID_PATTERN } from '@/lib/board/schema';
import type { Workspace } from '@/lib/board/workspace';
import { untrusted } from '@/lib/sources/config';
import { issues } from '@/lib/zod-issues';
import { isWindows } from '@/lib/platform';

/**
 * data/workspaces.json, written by the user only: { "<name>": "<folder>" }. A folder is absolute
 * or relative to the file. No MCP tool, route or CLI command creates or changes a workspace: a
 * model can only work inside the folders the user listed, through /api/mcp/<name>.
 */

export const WORKSPACE_MAX = 20;
/** Names that would be ambiguous in URLs or with the default workspace. */
const RESERVED = new Set(['default', 'b', 'w', 'api']);

export const WorkspacesConfig = z.record(z.string(), z.string().min(1).max(1000)).superRefine((value, ctx) => {
  const names = Object.keys(value);
  if (names.length > WORKSPACE_MAX) ctx.addIssue({ code: 'custom', message: `at most ${WORKSPACE_MAX} workspaces (got ${names.length})` });
  // Checked here rather than with a key schema: zod reports a bad record key without its message.
  for (const name of names) {
    if (!ID_PATTERN.test(name)) ctx.addIssue({ code: 'custom', path: [name], message: 'workspace names use a-z, 0-9, - and _ (max 64), starting with a letter or digit' });
    else if (RESERVED.has(name)) ctx.addIssue({ code: 'custom', path: [name], message: 'this name is reserved' });
  }
});

export function workspacesFile(env: Record<string, string | undefined> = process.env, cwd: string = process.cwd()): string {
  return path.resolve(/*turbopackIgnore: true*/ env.BOARD_WORKSPACES || path.join(/*turbopackIgnore: true*/ cwd, 'data', 'workspaces.json'));
}

const same = (a: string, b: string) => (isWindows() ? a.toLowerCase() === b.toLowerCase() : a === b);
const within = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Parses the config: workspaces in file order. Throws with a readable reason; a folder that is
 * the default boards folder, or inside or around it or another workspace, is refused so two
 * workspaces never share files (and their watchers never see each other's boards).
 */
export function parseWorkspaces(json: unknown, file: string, defaultDir: string = DATA_DIR): Workspace[] {
  const parsed = WorkspacesConfig.safeParse(json);
  if (!parsed.success) throw new Error(path.basename(file) + ' is invalid: ' + issues(parsed.error));
  const out: Workspace[] = [];
  for (const [name, folder] of Object.entries(parsed.data)) {
    const dataDir = path.resolve(/*turbopackIgnore: true*/ path.dirname(file), folder);
    for (const [other, dir] of [['the default boards folder', defaultDir] as const, ...out.map((w) => ['workspace "' + w.name + '"', w.dataDir] as const)]) {
      if (same(dir, dataDir) || within(dir, dataDir) || within(dataDir, dir)) throw new Error(path.basename(file) + ': the folder of "' + name + '" overlaps ' + other);
    }
    out.push({ name, dataDir });
  }
  return out;
}

let cache: { file: string; mtimeMs: number; size: number; list: Workspace[] } | undefined;

/**
 * The declared workspaces; [] when the file does not exist. Re-read when the file changes, so a
 * workspace added by hand works without a restart. An invalid file disables workspaces (logged).
 */
export function listWorkspaces(file: string = workspacesFile()): Workspace[] {
  let info;
  try {
    info = statSync(/*turbopackIgnore: true*/ file);
  } catch {
    cache = undefined;
    return [];
  }
  if (cache && cache.file === file && cache.mtimeMs === info.mtimeMs && cache.size === info.size) return cache.list;
  let list: Workspace[] = [];
  try {
    // Same rule as sources.json: a file another user could write would open folders to MCP writes.
    const reason = isWindows() ? null : untrusted(info, process.getuid?.());
    if (reason) throw new Error(path.basename(file) + ' ignored: ' + reason);
    list = parseWorkspaces(JSON.parse(readFileSync(/*turbopackIgnore: true*/ file, 'utf8')), file);
  } catch (error) {
    console.error('[board] workspaces ignored:', (error as Error).message);
  }
  cache = { file, mtimeMs: info.mtimeMs, size: info.size, list };
  return list;
}

export function findWorkspace(name: string, file?: string): Workspace | undefined {
  return listWorkspaces(file).find((w) => w.name === name);
}
