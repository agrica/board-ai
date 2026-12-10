import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { ChartContent } from '@/lib/board/schema';
import { chartSummary, downsampleRows, lttb, overviewIndices, rangeFromOverview, windowRows } from './chart-data';

type Chart = z.infer<typeof ChartContent>;

describe('lttb', () => {
  it('returns every index when there is nothing to thin', () => {
    expect(lttb([1, 2, 3], 10)).toEqual([0, 1, 2]);
    expect(lttb([1, 2, 3, 4], 2)).toEqual([0, 1, 2, 3]);
  });

  it('keeps the requested count, the ends and a lone spike', () => {
    const ys = Array.from({ length: 1000 }, (_, i) => (i === 500 ? 100 : Math.sin(i / 50)));
    const picked = lttb(ys, 50);
    expect(picked).toHaveLength(50);
    expect(picked[0]).toBe(0);
    expect(picked.at(-1)).toBe(999);
    expect(picked).toContain(500);
    expect(picked).toEqual(picked.toSorted((a, b) => a - b));
  });

  it('skips gaps instead of picking them', () => {
    const ys = Array.from({ length: 100 }, (_, i) => (i % 2 ? null : i));
    const picked = lttb(ys, 10);
    expect(picked.slice(1, -1).every((i) => ys[i] !== null)).toBe(true);
    // A bucket with only gaps still yields a point, so the count holds.
    expect(lttb([1, null, null, null, null, null, null, 2], 4)).toHaveLength(4);
  });
});

describe('downsampleRows', () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({ t: i, a: i === 1234 ? -50 : Math.cos(i / 30), b: i === 77 ? 999 : i % 7, c: 'x' }));

  it('leaves small data untouched', () => {
    const small = rows.slice(0, 300);
    expect(downsampleRows(small, ['a'])).toBe(small);
  });

  it('thins to about the threshold, keeping each series extremes on shared rows', () => {
    const out = downsampleRows(rows, ['a', 'b']);
    expect(out.length).toBeLessThanOrEqual(310);
    expect(out.length).toBeGreaterThan(200);
    expect(out).toContain(rows[1234]);
    expect(out).toContain(rows[77]);
    expect(out[0]).toBe(rows[0]);
    expect(out.at(-1)).toBe(rows[1999]);
    const ts = out.map((r) => Number(r.t));
    expect(ts).toEqual(ts.toSorted((x, y) => x - y));
  });

  it('copes with a series without numbers', () => {
    expect(downsampleRows(rows, ['c']).length).toBeLessThan(rows.length);
  });
});

describe('chartSummary', () => {
  const chart: Chart = { type: 'chart', kind: 'line', x: 'day', unit: 'ms', series: [{ key: 'p50', label: 'Médiane' }, { key: 'p95' }, { key: 'none' }], data: [{ day: 'lun', p50: 40, p95: 150 }, { day: 'mar', p50: 45, p95: 120, none: null }] };

  it('gives each series its min, max and last value', () => {
    const text = chartSummary(chart);
    expect(text).toContain('Graphique en courbes, 2 points de lun à mar.');
    expect(text).toContain('Médiane : min 40 ms, max 45 ms, dernière valeur 45 ms');
    expect(text).toContain('p95 : min 120 ms, max 150 ms, dernière valeur 120 ms');
    expect(text).toContain('none : aucune valeur');
  });

  it('lists pie slices and says when there is no data', () => {
    expect(chartSummary({ ...chart, kind: 'pie', unit: undefined, series: [{ key: 'p50' }], data: [{ day: 'lun', p50: 3 }, { day: 'mar', p50: null }] })).toBe('Graphique en secteurs, 2 éléments : lun 3, mar —.');
    const many = Array.from({ length: 13 }, (_, i) => ({ day: `j${i}`, p50: i }));
    expect(chartSummary({ ...chart, kind: 'pie', series: [{ key: 'p50' }], data: many })).toContain('…');
    expect(chartSummary({ ...chart, kind: 'bar', data: [] })).toBe('Graphique en barres sans données.');
    expect(chartSummary({ ...chart, kind: 'sankey', unit: undefined, targetKey: 'to', series: [{ key: 'p50' }], data: [{ day: 'A', to: 'B', p50: 2 }] })).toBe('Graphique de flux, 1 flux : A → B 2.');
    expect(chartSummary({ ...chart, kind: 'funnel', unit: undefined, series: [{ key: 'p50' }], data: [{ day: 'Visite', p50: 9 }] })).toBe('Graphique en entonnoir, 1 éléments : Visite 9.');
  });
});

describe('zoom window', () => {
  const data = Array.from({ length: 10_000 }, (_, i) => ({ t: i, v: Math.sin(i / 50) }));
  const overview = downsampleRows(data, ['v']);

  it('maps the slider on the thinned overview back to rows of the full data', () => {
    expect(rangeFromOverview(data, overview, 0, overview.length - 1)).toBeNull();
    const range = rangeFromOverview(data, overview, overview.length - 4, overview.length - 1);
    expect(range?.end).toBe(9_999);
    // A window over the last few overview rows holds every real row there, so zooming shows more detail.
    const shown = windowRows(data, range ?? null);
    expect(shown.length).toBeGreaterThan(50);
    expect(shown.length).toBeLessThanOrEqual(300);
    expect(downsampleRows(shown, ['v'])).toHaveLength(shown.length);
    expect(rangeFromOverview(data, overview, undefined, 3)).toBeUndefined();
    expect(rangeFromOverview(data, overview, 5, 2)).toBeUndefined();
  });

  it('puts the slider back where a window lies and clamps a window past the data', () => {
    expect(overviewIndices(data, overview, null)).toEqual({ startIndex: 0, endIndex: overview.length - 1 });
    const range = rangeFromOverview(data, overview, 10, 20)!;
    expect(overviewIndices(data, overview, range)).toEqual({ startIndex: 10, endIndex: 20 });
    expect(windowRows(data.slice(0, 100), { start: 150, end: 200 })).toEqual([data[99]]);
    expect(windowRows(data, null)).toBe(data);
  });
});
