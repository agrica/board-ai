import type { CardT } from './schema';

/**
 * Structural equality of JSON-like values, independent of object key order.
 *
 * Board data round-trips through JSON (files on disk, MCP arguments, hand edits), so key order is
 * an accident of who wrote it last: comparing JSON strings would report a card resent as-is, or a
 * file re-saved by an editor, as changed. Keys whose value is undefined count as absent, as in JSON.
 * No dependency on server modules: the browser bundle imports it through diff.ts.
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const arrayA = Array.isArray(a);
  if (arrayA !== Array.isArray(b)) return false;
  if (arrayA) {
    const left = a as unknown[];
    const right = b as unknown[];
    return left.length === right.length && left.every((value, i) => jsonEqual(value, right[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keysA = Object.keys(left).filter((k) => left[k] !== undefined);
  const keysB = Object.keys(right).filter((k) => right[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.hasOwn(right, k) && jsonEqual(left[k], right[k]));
}

/** The one card comparison used by writes, reloads, restores and live patches, so they agree on "unchanged". */
export function cardsEqual(a: CardT | undefined, b: CardT | undefined): boolean {
  return jsonEqual(a, b);
}

/** Card equality ignoring updatedAt: a card resent unchanged must not count as a change. */
export function sameCardContent(a: Omit<CardT, 'updatedAt'> & { updatedAt?: string }, b: Omit<CardT, 'updatedAt'> & { updatedAt?: string }): boolean {
  const { updatedAt: _a, ...left } = a;
  const { updatedAt: _b, ...right } = b;
  return jsonEqual(left, right);
}
