import { describe, expect, it } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import { cardText, isError, isFiltering, isProblem, isStale, matches, normalize, readFilter, staleAt, writeFilter } from './filter';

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
