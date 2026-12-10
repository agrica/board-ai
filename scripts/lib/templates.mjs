/**
 * Skeleton boards shipped in templates/: "board templates" lists them, "board new" applies one
 * under a new board id. A template is board_apply input (title, subtitle, sections, cards) plus a
 * "description" for the list; it never overwrites a board (expectedVersion 0).
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const here = path.dirname(fileURLToPath(import.meta.url));

/** templates/ next to board.mjs in a release (lib/../templates), at the repository root otherwise. */
export function templatesDir(candidates = [path.resolve(here, '../templates'), path.resolve(here, '../../templates')]) {
  return candidates.find((dir) => existsSync(dir)) ?? candidates.at(-1);
}

export async function listTemplates(dir = templatesDir()) {
  const names = (await readdir(dir)).filter((f) => f.endsWith('.json') && NAME.test(f.slice(0, -5))).toSorted();
  const list = [];
  for (const file of names) {
    const data = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
    list.push({ name: file.slice(0, -5), title: data.title, description: data.description ?? '' });
  }
  return list;
}

/** A template by name; the name is an id, so it cannot lead outside the folder. */
export async function loadTemplate(name, dir = templatesDir()) {
  if (!NAME.test(name)) throw new Error(`Invalid template name "${name}".`);
  let text;
  try {
    text = await readFile(path.join(dir, `${name}.json`), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Unknown template "${name}": run "board templates" to list them.`, { cause: error });
    throw error;
  }
  const { description: _description, ...input } = JSON.parse(text);
  return input;
}
