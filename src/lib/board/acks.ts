import { jsonEqual } from './equal';
import type { BoardT, CardT, FeedbackT } from './schema';

/**
 * What an acknowledgement points at, shared by the server (which forgets acks whose target changed
 * and tells agents which log line an ack names) and the page (which records them). No server
 * dependency: the browser bundle can import it.
 *
 * Targets: an alert card as a whole (no item), a status item by its label, a log line by
 * logItem(key). An ack holds for the problem the user saw, not for the card id forever: it goes
 * when its card is removed, when its alert or status item changes status, or when its log line is
 * no longer in the log.
 */

type LogLine = Extract<CardT['content'], { type: 'log' }>['lines'][number];

/** FNV-1a, enough to name a log line in a few characters: the feedback item field is capped at 200. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Keys from each line's content, numbered among identical lines: stable while a log trimmed with
 * `keep` drops its oldest lines, unlike index keys.
 */
export function lineKeys(lines: readonly LogLine[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const base = JSON.stringify([line.time ?? '', line.level ?? '', line.text]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}#${n}`;
  });
}

/** The feedback item naming a log line. */
export const logItem = (key: string) => `line-${shortHash(key)}`;

/** The log lines of a card by feedback item, for telling agents which line an ack names. */
export function logLinesByItem(card: CardT | undefined): Map<string, LogLine> {
  if (card?.content.type !== 'log') return new Map();
  const { lines } = card.content;
  const keys = lineKeys(lines);
  return new Map(keys.map((key, i) => [logItem(key), lines[i]!]));
}

const alertStatus = (c: CardT['content']) => (c.type === 'alert' ? c.status : undefined);

/** Whether an ack still points at the same problem after the card went from `before` to `after`. */
function stillHolds(ack: FeedbackT, before: CardT, after: CardT | undefined): boolean {
  if (!after) return false;
  if (before.content.type !== after.content.type) return false;
  const b = before.content;
  const a = after.content;
  if (ack.item === undefined) {
    // A card-level ack (alert): a new status is a new problem, as is a new card tone.
    return alertStatus(b) === alertStatus(a) && before.tone === after.tone;
  }
  if (b.type === 'status' && a.type === 'status') {
    const was = b.items.find((i) => i.label === ack.item);
    const now = a.items.find((i) => i.label === ack.item);
    return now !== undefined && was?.status === now.status;
  }
  if (a.type === 'log') return logLinesByItem(after).has(ack.item);
  return true;
}

/**
 * The acks a write makes stale: those of removed cards, and those whose target changed (see the
 * module comment). Cards the write did not change keep their acks.
 */
export function staleAcks(before: BoardT | null, after: BoardT | null, acks: readonly FeedbackT[]): FeedbackT[] {
  if (!before || !acks.length) return [];
  const old = new Map(before.cards.map((c) => [c.id, c]));
  const next = new Map((after?.cards ?? []).map((c) => [c.id, c]));
  return acks.filter((ack) => {
    const was = old.get(ack.card);
    // An ack recorded on a card this write did not know about (a race with the page) is left alone.
    if (!was) return false;
    const now = next.get(ack.card);
    if (now && jsonEqual(was, now)) return false;
    return !stillHolds(ack, was, now);
  });
}
