import 'server-only';
import { diffBoards } from './diff';
import { jsonEqual } from './equal';
import { HISTORY_LIMIT, listVersions, readVersion } from './history';
import type { BoardT, CardT } from './schema';
import { BoardError, getBoard } from './store';

/**
 * What changed on a board since a version an agent saw: a compact summary computed from the history
 * (the saved copy of that version) and the current board, so an agent coming back to a board reads
 * a few lines instead of the whole board.
 */

export interface CardChange {
  id: string;
  type: string;
  title: string;
  /** Envelope fields and content keys that differ ("tone", "content.rows"), for modified cards. */
  fields?: string[];
}

export interface BoardChanges {
  board: string;
  since: number;
  version: number;
  /** The version actually compared with: since itself, or the closest older one kept (then exact is false). */
  base: number;
  exact: boolean;
  settings?: string[];
  added: CardChange[];
  modified: CardChange[];
  removed: { id: string; title: string }[];
  reordered: boolean;
  /** Full current content of the requested cards that changed. */
  details?: CardT[];
  note?: string;
}

const SETTINGS = ['title', 'subtitle', 'columns', 'sections', 'present'] as const;

/** Which envelope fields and content keys differ between two versions of a card. */
function changedFields(before: CardT, after: CardT): string[] {
  const fields: string[] = [];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (key === 'updatedAt' || key === 'content') continue;
    if (!jsonEqual(before[key as keyof CardT], after[key as keyof CardT])) fields.push(key);
  }
  const a = before.content as Record<string, unknown>;
  const b = after.content as Record<string, unknown>;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) if (!jsonEqual(a[key], b[key])) fields.push('content.' + key);
  return fields;
}

const brief = (card: CardT): CardChange => ({ id: card.id, type: card.content.type, title: card.title });

/** The changes that turn `previous` into `current`, optionally restricted to some cards. */
export function describeChanges(previous: BoardT, current: BoardT, cards?: string[]): Omit<BoardChanges, 'board' | 'since' | 'base' | 'exact'> {
  const patch = diffBoards(previous, current);
  const wanted = (id: string) => cards === undefined || cards.includes(id);
  const before = new Map(previous.cards.map((c) => [c.id, c]));
  const settings = SETTINGS.filter((key) => !jsonEqual(previous[key] ?? null, current[key] ?? null));
  const upsert = (patch.upsert ?? []).filter((c) => wanted(c.id));
  const result: ReturnType<typeof describeChanges> = {
    version: current.version,
    ...(settings.length > 0 && cards === undefined && { settings: [...settings] }),
    added: upsert.filter((c) => !before.has(c.id)).map(brief),
    modified: upsert.filter((c) => before.has(c.id)).map((c) => ({ ...brief(c), fields: changedFields(before.get(c.id)!, c) })),
    removed: (patch.remove ?? []).filter(wanted).map((id) => ({ id, title: before.get(id)!.title })),
    reordered: cards === undefined && patch.order !== undefined,
  };
  if (cards !== undefined) result.details = upsert;
  return result;
}

/**
 * Changes since version `since`. When that version is not in the history (trimmed, or written by an
 * automatic source refresh, which keeps none), the closest older saved version is used instead and
 * the result says so: it may then list changes the caller had already seen, never miss one.
 */
export async function changesSince(id: string, since: number, cards?: string[]): Promise<BoardChanges> {
  const current = await getBoard(id);
  if (!current) throw new BoardError('Board "' + id + '" does not exist (deleted, or never created). board_history lists the versions of a deleted board.');
  if (since > current.version) throw new BoardError('Board "' + id + '" is at version ' + current.version + ': version ' + since + ' does not exist yet.');
  const empty = { board: id, since, base: since, exact: true, added: [], modified: [], removed: [], reordered: false };
  if (since === current.version) return { ...empty, version: current.version, ...(cards && { details: [] }), note: 'No change since version ' + since + '.' };
  let base = since;
  let raw = since === 0 ? JSON.stringify({ ...current, cards: [], sections: [], version: 0 }) : readVersion(id, since);
  if (raw === null) {
    const older = listVersions(id, HISTORY_LIMIT).find((v) => v.version < since);
    if (!older) {
      const oldest = listVersions(id, HISTORY_LIMIT).at(-1);
      throw new BoardError(
        'Version ' + since + ' of board "' + id + '" is no longer kept' +
          (oldest ? ' (oldest kept: version ' + oldest.version + ')' : ' (no saved version)') +
          ': the history keeps the last ' + HISTORY_LIMIT + ' versions, and automatic source refreshes keep none. Read the board again with board_get.',
      );
    }
    base = older.version;
    raw = readVersion(id, base)!;
  }
  const previous = JSON.parse(raw) as BoardT;
  const changes = describeChanges(previous, current, cards);
  const result: BoardChanges = { ...empty, ...changes, base, exact: base === since };
  if (!result.exact) result.note = 'Version ' + since + ' is not in the history; compared with version ' + base + ', the closest older one kept, so some changes listed may predate ' + since + '.';
  return result;
}
