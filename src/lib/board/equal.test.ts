import { describe, expect, it } from 'vitest';
import { cardsEqual, jsonEqual, sameCardContent } from './equal';
import type { CardT } from './schema';

const card = (extra: Partial<CardT> = {}): CardT => ({
  id: 'a',
  title: 'A',
  content: { type: 'kpi', value: 1, unit: '%' },
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

describe('jsonEqual', () => {
  it('ignores object key order at every depth', () => {
    expect(jsonEqual({ a: 1, b: { c: [1, { d: 2, e: 3 }] } }, { b: { c: [1, { e: 3, d: 2 }] }, a: 1 })).toBe(true);
  });

  it('treats undefined values as absent keys, like JSON', () => {
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(jsonEqual({ a: undefined }, { b: undefined })).toBe(true);
  });

  it('tells apart different values, lengths, keys and kinds', () => {
    expect(jsonEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(jsonEqual({ a: 1 }, { b: 1 })).toBe(false);
    expect(jsonEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual([1], [1, 1])).toBe(false);
    expect(jsonEqual([], {})).toBe(false);
    expect(jsonEqual({}, null)).toBe(false);
    expect(jsonEqual(null, null)).toBe(true);
    expect(jsonEqual('1', 1)).toBe(false);
    expect(jsonEqual(undefined, {})).toBe(false);
  });
});

describe('cardsEqual and sameCardContent', () => {
  it('compares whole cards whatever their key order', () => {
    const reordered = { updatedAt: card().updatedAt, content: { unit: '%', value: 1, type: 'kpi' }, title: 'A', id: 'a' } as CardT;
    expect(cardsEqual(card(), reordered)).toBe(true);
    expect(cardsEqual(card(), card({ title: 'B' }))).toBe(false);
    expect(cardsEqual(card(), undefined)).toBe(false);
    expect(cardsEqual(undefined, undefined)).toBe(true);
  });

  it('ignores updatedAt when comparing a stored card with an input', () => {
    const { updatedAt: _updatedAt, ...input } = card();
    expect(sameCardContent(card({ updatedAt: '2030-01-01T00:00:00.000Z' }), input)).toBe(true);
    expect(sameCardContent(card(), { ...input, title: 'Other' })).toBe(false);
  });
});
