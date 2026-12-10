import { cardsEqual, jsonEqual } from './equal';
import type { BoardT, CardT, SectionT } from './schema';

/**
 * The difference between two consecutive versions of a board, sent to the browser instead of the
 * whole board when it is smaller. A client applies it only on top of `fromVersion`: settings
 * replace, removed ids go, upserted cards replace in place or are appended, then `order` (when
 * present) reorders the cards.
 */
export interface BoardPatch {
  fromVersion: number;
  version: number;
  updatedAt: string;
  /** Present only when a setting changed; a missing subtitle or present means it was removed. */
  settings?: { title: string; subtitle?: string; columns: number; sections: SectionT[]; present?: BoardT['present'] };
  upsert?: CardT[];
  remove?: string[];
  /** Full card order, present only when applying remove and upsert would not give it. */
  order?: string[];
}

/** Computes the patch that turns `previous` into `next`. */
export function diffBoards(previous: BoardT, next: BoardT): BoardPatch {
  const patch: BoardPatch = { fromVersion: previous.version, version: next.version, updatedAt: next.updatedAt };

  const settingsChanged =
    previous.title !== next.title ||
    previous.subtitle !== next.subtitle ||
    previous.columns !== next.columns ||
    !jsonEqual(previous.sections, next.sections) ||
    !jsonEqual(previous.present ?? null, next.present ?? null);
  if (settingsChanged) {
    patch.settings = { title: next.title, columns: next.columns, sections: next.sections };
    if (next.subtitle !== undefined) patch.settings.subtitle = next.subtitle;
    if (next.present !== undefined) patch.settings.present = next.present;
  }

  const before = new Map(previous.cards.map((c) => [c.id, c]));
  const after = new Set(next.cards.map((c) => c.id));
  const upsert = next.cards.filter((c) => !cardsEqual(before.get(c.id), c));
  const remove = previous.cards.filter((c) => !after.has(c.id)).map((c) => c.id);
  if (upsert.length) patch.upsert = upsert;
  if (remove.length) patch.remove = remove;

  // What the client ends up with without an explicit order: kept cards in place, new ones appended.
  const kept = previous.cards.map((c) => c.id).filter((id) => after.has(id));
  const added = upsert.filter((c) => !before.has(c.id)).map((c) => c.id);
  const order = next.cards.map((c) => c.id);
  if (!jsonEqual([...kept, ...added], order)) patch.order = order;
  return patch;
}

/**
 * Applies a patch to the board it was computed from. Returns null when the patch does not follow
 * the board shown (missed or reordered events): the caller must then fetch a fresh snapshot,
 * because applying it anyway would silently drop the changes in between.
 */
export function applyPatch(board: BoardT | null, patch: BoardPatch): BoardT | null {
  if (!board || board.version !== patch.fromVersion) return null;
  const next: BoardT = { ...board };
  if (patch.settings) {
    const { title, subtitle, columns, sections, present } = patch.settings;
    next.title = title;
    next.columns = columns;
    next.sections = sections;
    if (subtitle === undefined) delete next.subtitle;
    else next.subtitle = subtitle;
    if (present === undefined) delete next.present;
    else next.present = present;
  }
  let cards = board.cards;
  if (patch.remove?.length) {
    const removed = new Set(patch.remove);
    cards = cards.filter((card) => !removed.has(card.id));
  }
  if (patch.upsert?.length) {
    cards = [...cards];
    const index = new Map(cards.map((card, i) => [card.id, i]));
    for (const card of patch.upsert) {
      const at = index.get(card.id);
      if (at === undefined) {
        index.set(card.id, cards.length);
        cards.push(card);
      } else cards[at] = card;
    }
  }
  if (patch.order) {
    const byId = new Map(cards.map((card) => [card.id, card]));
    const ordered = patch.order.flatMap((id) => {
      const card = byId.get(id);
      if (!card) return [];
      byId.delete(id);
      return [card];
    });
    // A card the order forgot is kept at the end rather than lost from view.
    cards = [...ordered, ...byId.values()];
  }
  next.cards = cards;
  next.version = patch.version;
  next.updatedAt = patch.updatedAt;
  return next;
}
