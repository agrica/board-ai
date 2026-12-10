import * as z from 'zod';
import { arrayFields } from '@/lib/board/card-patch';
import { CARD_TYPES, CardContent, type CardT } from '@/lib/board/schema';

/**
 * Filtering reads card content structurally rather than per type: content types keep being added
 * and a filter that ignored a new type would hide its problems from the "Problèmes" view.
 */

export type Only = 'all' | 'issues';
export type Filter = { only: Only; q: string };

const BAD = new Set(['warning', 'warn', 'error', 'critical', 'fatal']);
/** The subset desktop notifications fire on: a warning is worth a glance at the board, not an interruption. */
const ERROR = new Set(['error', 'critical', 'fatal']);

type Bag = Record<string, unknown>;
/** Which status words count: every problem (BAD) or errors only (ERROR). */
type Level = (value: unknown) => boolean;
const isBag = (value: unknown): value is Bag => typeof value === 'object' && value !== null && !Array.isArray(value);
const isBad: Level = (value) => typeof value === 'string' && BAD.has(value.toLowerCase());
const isErr: Level = (value) => typeof value === 'string' && ERROR.has(value.toLowerCase());
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/** Thresholds are steps ({ at, status }), the one shape the schema and the sources writer produce; the last step reached decides. */
function crossesThreshold(item: Bag, level: Level): boolean {
  const value = num(item.value);
  if (value === undefined || !Array.isArray(item.thresholds)) return false;
  const reached = item.thresholds
    .filter(isBag)
    .map((step) => ({ at: num(step.at), status: step.status }))
    .filter((step): step is { at: number; status: unknown } => step.at !== undefined)
    .toSorted((a, b) => a.at - b.at)
    .filter((step) => value >= step.at)
    .at(-1);
  return reached !== undefined && level(reached.status);
}

function elementIsProblem(element: unknown, level: Level): boolean {
  if (!isBag(element)) return false;
  return level(element.status) || level(element.tone) || level(element.level) || crossesThreshold(element, level);
}

/** Element fields elementIsProblem reads. */
const STATUS_KEYS = new Set(['status', 'tone', 'level', 'thresholds']);

/**
 * Arrays whose elements carry a status that does not report a state: chart annotations (the status only
 * colors a reference line) and kanban columns (read by columnHasProblem: a flagged column only counts
 * when an item sits in it). Keyed "type.field".
 */
export const NOT_PROBLEM_ARRAYS: ReadonlySet<string> = new Set(['chart.annotations', 'kanban.columns']);

const unwrapSchema = (schema: z.ZodType): z.ZodType => {
  let current = schema;
  for (let inner = (current.def as { innerType?: z.ZodType }).innerType; inner; inner = (current.def as { innerType?: z.ZodType }).innerType) current = inner;
  return current;
};

/** Field names an array's elements may hold, unions included (an element schema with no shape, like a record, has none). */
function elementKeys(schema: z.ZodType): string[] {
  const element = unwrapSchema(schema);
  if (element instanceof z.ZodObject) return Object.keys(element.shape);
  if (element instanceof z.ZodUnion) return (element.options as z.ZodType[]).flatMap(elementKeys);
  return [];
}

/**
 * For each card type, the top-level content arrays whose elements can carry a status, read from the schema
 * so a new card type (or a new status field) is covered without touching this file. Tree nodes are a flat
 * list linked by parent ids, so scanning the array reaches every nested node.
 */
export const PROBLEM_ARRAYS: ReadonlyMap<string, readonly string[]> = new Map(
  CARD_TYPES.map((type) => {
    const shape = CardContent.options.find((o) => o.shape.type.value === type)!.shape as Record<string, z.ZodType>;
    const fields = arrayFields(type).filter((field) => {
      if (NOT_PROBLEM_ARRAYS.has(`${type}.${field}`)) return false;
      const array = unwrapSchema(shape[field]!);
      return array instanceof z.ZodArray && elementKeys(array.element as z.ZodType).some((key) => STATUS_KEYS.has(key));
    });
    return [type, fields];
  }),
);

function tableHasProblem(content: Bag, level: Level): boolean {
  if (!Array.isArray(content.columns) || !Array.isArray(content.rows)) return false;
  const keys = content.columns.filter((col) => isBag(col) && col.format === 'status' && typeof col.key === 'string').map((col) => (col as Bag).key as string);
  return keys.length > 0 && content.rows.some((row) => isBag(row) && keys.some((key) => level(row[key])));
}

/** Kanban-like content: an item sitting in a column flagged warning or error (e.g. "Bloqué"). */
function columnHasProblem(content: Bag, level: Level): boolean {
  if (!Array.isArray(content.columns) || !Array.isArray(content.items)) return false;
  const bad = new Set(content.columns.filter((col) => isBag(col) && level(col.status)).map((col) => (col as Bag).id));
  return bad.size > 0 && content.items.some((item) => isBag(item) && bad.has(item.column));
}

/** The card's tone, its content's own status, or any of its entries, read at the given level. */
function cardHas(card: CardT, level: Level): boolean {
  if (level(card.tone)) return true;
  const content: unknown = card.content;
  if (!isBag(content)) return false;
  if (elementIsProblem(content, level) || tableHasProblem(content, level) || columnHasProblem(content, level)) return true;
  // A type the schema does not know (an old board file): every top-level array is read.
  const fields = PROBLEM_ARRAYS.get(String(content.type)) ?? Object.keys(content).filter((key) => Array.isArray(content[key]));
  return fields.some((field) => {
    const list = content[field];
    return Array.isArray(list) && list.some((element) => elementIsProblem(element, level));
  });
}

/**
 * When the card turns stale, in epoch milliseconds; undefined when it has no staleAfter or an unreadable updatedAt.
 * Shared by the card's "Périmé" mark and the filters, so a card that shows as stale also counts as a problem.
 */
export function staleAt(card: Pick<CardT, 'updatedAt' | 'staleAfter'>): number | undefined {
  const updated = Date.parse(card.updatedAt);
  return card.staleAfter === undefined || Number.isNaN(updated) ? undefined : updated + card.staleAfter * 1000;
}

/** setTimeout overflows past 2^31-1 ms (about 24.8 days), shorter than the 30-day maximum staleAfter. */
export const MAX_TIMER_MS = 2_147_483_647;

export function isStale(card: Pick<CardT, 'updatedAt' | 'staleAfter'>, now: number): boolean {
  const at = staleAt(card);
  return at !== undefined && now > at;
}

/**
 * A card needs attention when its tone, its own status or any of its entries says warning or error,
 * or, given the current time, when its data has gone stale. Without `now` staleness is not judged:
 * the server render has no clock the client would agree with.
 */
export function isProblem(card: CardT, now?: number): boolean {
  if (now !== undefined && isStale(card, now)) return true;
  return cardHas(card, isBad);
}

/**
 * Error level only (error, critical, fatal), staleness aside: the same structural reading as isProblem,
 * so a card the "Problèmes" view shows in error is exactly one a desktop notification fires for.
 */
export function isError(card: CardT): boolean {
  return cardHas(card, isErr);
}

/** Fields that hold identifiers, enums or URLs: matching them would surface cards for words nobody reads. */
const NOT_TEXT = new Set(['type', 'href', 'format', 'align', 'key', 'kind', 'status', 'tone', 'level', 'language', 'density', 'direction', 'sentiment', 'updatedAt', 'x']);
const MAX_DEPTH = 4;

function collect(value: unknown, out: string[], depth: number): void {
  if (typeof value === 'string') out.push(value);
  else if (typeof value === 'number') out.push(String(value));
  else if (depth >= MAX_DEPTH) return;
  else if (Array.isArray(value)) for (const v of value) collect(v, out, depth + 1);
  else if (isBag(value)) for (const [k, v] of Object.entries(value)) if (!NOT_TEXT.has(k)) collect(v, out, depth + 1);
}

/** Case- and accent-insensitive, so "etat" finds "État". */
export function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

export function cardText(card: CardT): string {
  const out = [card.title, card.subtitle ?? '', card.source ?? ''];
  collect(card.content, out, 0);
  return normalize(out.join('\n'));
}

export function matches(card: CardT, filter: Filter, now?: number): boolean {
  if (filter.only === 'issues' && !isProblem(card, now)) return false;
  const words = normalize(filter.q).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = cardText(card);
  return words.every((word) => text.includes(word));
}

export const isFiltering = (filter: Filter) => filter.only === 'issues' || filter.q.trim() !== '';

export function readFilter(params: { only?: string | null; q?: string | null }): Filter {
  return { only: params.only === 'issues' ? 'issues' : 'all', q: params.q ?? '' };
}

/** Writes the filter into a query string, leaving every other parameter (wall, cycle...) as it was. */
export function writeFilter(search: string, filter: Filter): string {
  const params = new URLSearchParams(search);
  if (filter.only === 'issues') params.set('only', 'issues');
  else params.delete('only');
  if (filter.q) params.set('q', filter.q);
  else params.delete('q');
  const query = params.toString();
  return query ? `?${query}` : '';
}
