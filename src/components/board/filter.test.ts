import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { arrayFields } from '@/lib/board/card-patch';
import { CARD_TYPES, CardContent, type CardT } from '@/lib/board/schema';
import { NOT_PROBLEM_ARRAYS, PROBLEM_ARRAYS, STATUS_KEYS, cardText, isError, isFiltering, isProblem, isStale, matches, normalize, readFilter, staleAt, writeFilter } from './filter';

const card = (content: unknown, extra: Partial<CardT> = {}): CardT =>
  ({ id: 'c', title: 'Carte', updatedAt: '2026-12-10T08:00:00Z', content, ...extra }) as CardT;

describe('isProblem', () => {
  it.each([
    ['a warning tone', card({ type: 'kpi', value: 1 }, { tone: 'warning' })],
    ['an error tone', card({ type: 'kpi', value: 1 }, { tone: 'error' })],
    ['a kpi status', card({ type: 'kpi', value: 1, status: 'error' })],
    ['an alert', card({ type: 'alert', status: 'warning', message: 'Disque' })],
    ['a status item', card({ type: 'status', items: [{ label: 'api', status: 'ok' }, { label: 'db', status: 'error' }] })],
    ['a list item', card({ type: 'list', items: [{ label: 'x', status: 'warning' }] })],
    ['a timeline event', card({ type: 'timeline', events: [{ time: 'J-1', label: 'x', status: 'error' }] })],
    ['a log line', card({ type: 'log', lines: [{ text: 'boom', level: 'error' }] })],
    ['a warn log line', card({ type: 'log', lines: [{ text: 'hmm', level: 'warn' }] })],
    ['a status cell', card({ type: 'table', columns: [{ key: 's', header: 'S', format: 'status' }], rows: [{ s: 'ok' }, { s: 'warning' }] })],
    ['a gauge past a step', card({ type: 'gauge', items: [{ label: 'cpu', value: 91, thresholds: [{ at: 0, status: 'ok' }, { at: 90, status: 'error' }] }] })],
    ['an item in a flagged kanban column', card({ type: 'kanban', columns: [{ id: 'todo', label: 'À faire' }, { id: 'stuck', label: 'Bloqué', status: 'error' }], items: [{ label: 'x', column: 'stuck' }] })],
  ])('flags %s', (_, c) => {
    expect(isProblem(c)).toBe(true);
  });

  it.each([
    ['a calm card', card({ type: 'kpi', value: 1, status: 'ok' }, { tone: 'success' })],
    ['a non-object content', card('weird')],
    ['a gauge under its steps', card({ type: 'gauge', items: [{ label: 'cpu', value: 40, thresholds: [{ at: 50, status: 'warning' }, { value: 'x' }, { from: 0, tone: 'success' }] }] })],
    ['a gauge without thresholds', card({ type: 'gauge', items: [{ label: 'cpu', value: 99 }] })],
    ['malformed thresholds', card({ type: 'future', value: 99, thresholds: 'high' })],
    ['a { warning, error } pair, a shape no schema produces', card({ type: 'future', value: 75, thresholds: { warning: 70, error: 90 } })],
    ['unsorted steps whose last reached one is fine', card({ type: 'gauge', items: [{ label: 'cpu', value: 95, thresholds: [{ at: 90, status: 'ok' }, { at: 50, status: 'warning' }] }] })],
    ['an error word in a text cell', card({ type: 'table', columns: [{ key: 'n', header: 'N' }], rows: [{ n: 'error' }] })],
    ['an empty flagged kanban column', card({ type: 'kanban', columns: [{ id: 'stuck', label: 'Bloqué', status: 'error' }, { id: 'done', label: 'Fait' }], items: [{ label: 'x', column: 'done' }] })],
    ['info log lines', card({ type: 'log', lines: [{ text: 'ok', level: 'info' }, 'raw'] })],
  ])('leaves %s alone', (_, c) => {
    expect(isProblem(c)).toBe(false);
  });
});

/**
 * One card per (type, array) the schema lets carry a status on an element, each with a single error element.
 * PROBLEM_ARRAYS must equal the map derived from the schema (below), so a card type added with a status-bearing array fails here until
 * it gets a sample, which proves the problem filter (and notifications, tab flags, exports) see it.
 */
const ERROR_SAMPLES: Record<string, unknown> = {
  'list.items': { type: 'list', items: [{ label: 'ok' }, { label: 'x', status: 'error' }] },
  'status.items': { type: 'status', items: [{ label: 'api', status: 'ok' }, { label: 'db', status: 'error' }] },
  'progress.items': { type: 'progress', items: [{ label: 'x', value: 10, status: 'error' }] },
  'gauge.items': { type: 'gauge', items: [{ label: 'cpu', value: 95, thresholds: [{ at: 0, status: 'ok' }, { at: 90, status: 'error' }] }] },
  'timeline.events': { type: 'timeline', events: [{ time: 'J-1', label: 'x', status: 'error' }] },
  'log.lines': { type: 'log', lines: [{ text: 'fine' }, { text: 'boom', level: 'error' }] },
  'kanban.items': { type: 'kanban', columns: [{ id: 'todo', label: 'À faire' }, { id: 'done', label: 'Fait' }], items: [{ label: 'x', column: 'todo', status: 'error' }] },
  'tree.nodes': {
    type: 'tree',
    nodes: [{ id: 'root', label: 'Racine' }, { id: 'a', parent: 'root', label: 'A', status: 'ok' }, { id: 'b', parent: 'a', label: 'B', status: 'error' }],
  },
};

const unwrap = (schema: z.ZodType): z.ZodType => {
  const inner = (schema.def as { innerType?: z.ZodType }).innerType;
  return inner ? unwrap(inner) : schema;
};
const elementShapes = (schema: z.ZodType): Record<string, z.ZodType>[] => {
  const s = unwrap(schema);
  if (s instanceof z.ZodObject) return [s.shape as Record<string, z.ZodType>];
  if (s instanceof z.ZodUnion) return (s.options as z.ZodType[]).flatMap(elementShapes);
  return [];
};

/** Field names an array's elements may hold, unions included (an element schema with no shape, like a record, has none). */
const elementKeys = (schema: z.ZodType): string[] => elementShapes(schema).flatMap((shape) => Object.keys(shape));

/** PROBLEM_ARRAYS as the schema defines it: per card type, the arrays whose elements carry a STATUS_KEYS field. */
const derivedProblemArrays = (): Map<string, string[]> =>
  new Map(
    CARD_TYPES.map((type) => {
      const shape = CardContent.options.find((o) => o.shape.type.value === type)!.shape as Record<string, z.ZodType>;
      const fields = arrayFields(type).filter((field) => {
        if (NOT_PROBLEM_ARRAYS.has(`${type}.${field}`)) return false;
        const array = unwrap(shape[field]!);
        return array instanceof z.ZodArray && elementKeys(array.element as z.ZodType).some((key) => STATUS_KEYS.has(key));
      });
      return [type, fields];
    }),
  );

describe('problem arrays follow the schema', () => {
  const covered = [...PROBLEM_ARRAYS].flatMap(([type, fields]) => fields.map((field) => `${type}.${field}`));

  it('matches the map derived from the zod schema (update PROBLEM_ARRAYS in filter.ts when this fails)', () => {
    // filter.ts ships to the browser, so it holds this map statically instead of walking zod at runtime.
    const derived = derivedProblemArrays();
    expect(Object.fromEntries([...PROBLEM_ARRAYS].map(([type, fields]) => [type, [...fields].toSorted()]))).toEqual(
      Object.fromEntries([...derived].map(([type, fields]) => [type, fields.toSorted()])),
    );
  });

  it('only names decorative arrays that exist in the schema', () => {
    for (const key of NOT_PROBLEM_ARRAYS) {
      const [type, field] = key.split('.') as [string, string];
      expect(arrayFields(type)).toContain(field);
    }
  });

  it('reads every card type of the schema', () => {
    expect([...PROBLEM_ARRAYS.keys()].toSorted()).toEqual([...CARD_TYPES].toSorted());
  });

  it('has an error sample for every status-bearing array, and only for those', () => {
    expect(covered.toSorted()).toEqual(Object.keys(ERROR_SAMPLES).toSorted());
    expect(covered).toContain('tree.nodes');
  });

  it.each(Object.entries(ERROR_SAMPLES))('flags one error element in %s', (_, content) => {
    const parsed = CardContent.parse(content);
    expect(isProblem(card(parsed))).toBe(true);
    expect(isError(card(parsed))).toBe(true);
  });

  it('flags a warning deep in a tree as a problem but not as an error', () => {
    const tree = card(CardContent.parse({ type: 'tree', nodes: [{ id: 'r', label: 'R' }, { id: 'c', parent: 'r', label: 'C' }, { id: 'g', parent: 'c', label: 'G', status: 'warning' }] }));
    expect(isProblem(tree)).toBe(true);
    expect(isError(tree)).toBe(false);
  });

  it('names every status enum on an element status, tone or level, the fields the filter reads', () => {
    // A field typed with a status-like enum under another name (severity...) would escape the filter.
    const misnamed: string[] = [];
    for (const type of CARD_TYPES) {
      const shape = CardContent.options.find((o) => o.shape.type.value === type)!.shape as Record<string, z.ZodType>;
      for (const field of arrayFields(type)) {
        const array = unwrap(shape[field]!);
        if (!(array instanceof z.ZodArray)) continue;
        for (const element of elementShapes(array.element as z.ZodType)) {
          for (const [key, value] of Object.entries(element)) {
            const inner = unwrap(value);
            const isStatusEnum = inner instanceof z.ZodEnum && inner.options.some((o) => o === 'error' || o === 'warning' || o === 'warn');
            if (isStatusEnum && !['status', 'tone', 'level'].includes(key)) misnamed.push(`${type}.${field}[].${key}`);
          }
        }
      }
    }
    expect(misnamed).toEqual([]);
  });

  it('leaves decorative statuses alone', () => {
    expect([...NOT_PROBLEM_ARRAYS].every((key) => !covered.includes(key))).toBe(true);
    const chart = CardContent.parse({ type: 'chart', kind: 'line', x: 'd', series: [{ key: 'v' }], data: [{ d: 'a', v: 1 }], annotations: [{ kind: 'line', axis: 'y', value: 1, status: 'error' }] });
    const figure = { type: 'figure', shapes: [{ kind: 'point', at: [0, 0], color: 'error' }] };
    expect(isProblem(card(chart))).toBe(false);
    expect(isProblem(card(figure))).toBe(false);
  });
});

describe('staleness', () => {
  const at = Date.parse('2026-12-10T08:00:00Z');
  const watched = card({ type: 'kpi', value: 1 }, { staleAfter: 60 });

  it('counts a card past its staleAfter as a problem once the time is known', () => {
    expect(staleAt(watched)).toBe(at + 60_000);
    expect(isProblem(watched, at + 60_000)).toBe(false);
    expect(isProblem(watched, at + 60_001)).toBe(true);
    expect(isProblem(watched)).toBe(false);
    expect(matches(watched, { only: 'issues', q: '' }, at + 120_000)).toBe(true);
    expect(matches(watched, { only: 'issues', q: '' }, at)).toBe(false);
  });

  it('never judges a card without staleAfter or with an unreadable date', () => {
    expect(staleAt(card({ type: 'kpi', value: 1 }))).toBeUndefined();
    expect(isStale(card({ type: 'kpi', value: 1 }, { staleAfter: 60, updatedAt: 'hier' }), at * 2)).toBe(false);
  });
});

describe('search', () => {
  const c = card(
    { type: 'table', columns: [{ key: 'name', header: 'Nom' }], rows: [{ name: 'Étape finale', n: 42 }], density: 'compact' },
    { title: 'Déploiement', subtitle: 'Production', source: 'kubectl get pods' },
  );

  it('ignores case and accents', () => {
    expect(normalize('ÉtÀt')).toBe('etat');
  });

  it('reads title, subtitle, source and content texts but not enum fields', () => {
    const text = cardText(c);
    for (const word of ['deploiement', 'production', 'kubectl', 'etape finale', '42', 'nom']) expect(text).toContain(word);
    expect(text).not.toContain('compact');
    expect(text).not.toContain('table');
  });

  it('stops at a sane depth', () => {
    const deep = card({ type: 'x', a: { b: { c: { d: { e: 'caché' } } } } });
    expect(cardText(deep)).not.toContain('cache');
  });

  it('needs every word, combined with the problem filter', () => {
    expect(matches(c, { only: 'all', q: '  ' })).toBe(true);
    expect(matches(c, { only: 'all', q: 'prod etape' })).toBe(true);
    expect(matches(c, { only: 'all', q: 'prod absent' })).toBe(false);
    expect(matches(c, { only: 'issues', q: '' })).toBe(false);
    expect(matches({ ...c, tone: 'error' }, { only: 'issues', q: 'prod' })).toBe(true);
  });
});

describe('URL state', () => {
  it('reads tolerant values', () => {
    expect(readFilter({})).toEqual({ only: 'all', q: '' });
    expect(readFilter({ only: 'issues', q: 'api' })).toEqual({ only: 'issues', q: 'api' });
    expect(readFilter({ only: 'bogus', q: null })).toEqual({ only: 'all', q: '' });
  });

  it('writes the filter and keeps other parameters', () => {
    expect(writeFilter('?wall=1', { only: 'issues', q: 'api db' })).toBe('?wall=1&only=issues&q=api+db');
    expect(writeFilter('?only=issues&q=x&wall=1', { only: 'all', q: '' })).toBe('?wall=1');
    expect(writeFilter('', { only: 'all', q: '' })).toBe('');
  });

  it('knows when a filter is active', () => {
    expect(isFiltering({ only: 'all', q: ' ' })).toBe(false);
    expect(isFiltering({ only: 'all', q: 'x' })).toBe(true);
    expect(isFiltering({ only: 'issues', q: '' })).toBe(true);
  });
});

describe('isError', () => {
  it.each([
    ['an error tone', card({ type: 'kpi', value: 1 }, { tone: 'error' })],
    ['a critical status', card({ type: 'kpi', value: 1, status: 'critical' })],
    ['an error log line', card({ type: 'log', lines: [{ text: 'boom', level: 'error' }] })],
    ['an error status cell', card({ type: 'table', columns: [{ key: 's', header: 'S', format: 'status' }], rows: [{ s: 'error' }] })],
    ['an item in an error column', card({ type: 'kanban', columns: [{ id: 'ko', title: 'KO', status: 'error' }], items: [{ id: 'i', title: 'x', column: 'ko' }] })],
    ['a gauge past an error step', card({ type: 'gauge', items: [{ label: 'cpu', value: 99, thresholds: [{ at: 90, status: 'error' }] }] })],
  ])('flags %s', (_, c) => expect(isError(c)).toBe(true));

  it.each([
    ['a warning tone', card({ type: 'kpi', value: 1 }, { tone: 'warning' })],
    ['a warn log line', card({ type: 'log', lines: [{ text: 'hmm', level: 'warn' }] })],
    ['a stale card', card({ type: 'kpi', value: 1 }, { staleAfter: 1 })],
    ['plain text', card('texte')],
  ])('leaves %s alone', (_, c) => expect(isError(c)).toBe(false));
});
