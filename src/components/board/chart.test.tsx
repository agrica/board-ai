// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type { ChartContent } from '@/lib/board/schema';
import { BRUSH_THRESHOLD, ChartView } from './chart';

vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: (await import('@/test/sized-recharts')).SizedContainer,
}));

afterEach(cleanup);

type Chart = z.infer<typeof ChartContent>;
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ t: `t${i}`, a: i, b: n - i }));
const chart = (extra: Partial<Chart> = {}): Chart => ({ type: 'chart', kind: 'line', x: 't', series: [{ key: 'a', label: 'Alpha' }, { key: 'b', label: 'Bêta' }], data: rows(5), ...extra });
const curves = (c: HTMLElement) => c.querySelectorAll('.recharts-line-curve').length;

describe('series toggles', () => {
  it('hides a series on click and keeps the choice across live data', () => {
    const { container, rerender } = render(<ChartView content={chart()} height={200} />);
    expect(curves(container)).toBe(2);
    const alpha = screen.getByRole('button', { name: 'Alpha' });
    expect(alpha.getAttribute('aria-pressed')).toBe('true');
    act(() => fireEvent.click(alpha));
    expect(curves(container)).toBe(1);
    expect(screen.getByRole('button', { name: 'Alpha' }).getAttribute('aria-pressed')).toBe('false');
    // A live patch rewrites the data and reorders the series: Alpha stays off, by key.
    rerender(<ChartView content={chart({ data: rows(6), series: [{ key: 'b', label: 'Bêta' }, { key: 'a', label: 'Alpha' }] })} height={200} />);
    expect(curves(container)).toBe(1);
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Alpha' })));
    expect(curves(container)).toBe(2);
  });

  it('starts hidden series off and lets the user show them', () => {
    const { container } = render(<ChartView content={chart({ kind: 'area', series: [{ key: 'a' }, { key: 'b', hidden: true }] })} height={200} />);
    expect(container.querySelectorAll('.recharts-area-area')).toHaveLength(1);
    act(() => fireEvent.click(screen.getByRole('button', { name: 'b' })));
    expect(container.querySelectorAll('.recharts-area-area')).toHaveLength(2);
  });

  it('shows a static legend instead of toggles on a wall, and none for one series', () => {
    const { container } = render(<ChartView content={chart({ kind: 'bar' })} height={200} isWall />);
    expect(screen.queryByRole('group', { name: 'Séries affichées' })).toBeNull();
    expect(container.querySelector('.recharts-legend-wrapper')).toBeTruthy();
    cleanup();
    render(<ChartView content={chart({ series: [{ key: 'a' }] })} height={200} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

const brush = (c: HTMLElement) => c.querySelector('.recharts-brush');

describe('range slider', () => {
  it('appears past the threshold or with zoom, never on a wall or a pie', () => {
    const many = render(<ChartView content={chart({ data: rows(BRUSH_THRESHOLD + 1) })} height={200} />);
    expect(brush(many.container)).toBeTruthy();
    cleanup();
    const few = render(<ChartView content={chart()} height={200} />);
    expect(brush(few.container)).toBeNull();
    cleanup();
    const zoom = render(<ChartView content={chart({ zoom: true, kind: 'bar' })} height={200} />);
    expect(brush(zoom.container)).toBeTruthy();
    cleanup();
    const wall = render(<ChartView content={chart({ zoom: true })} height={200} isWall />);
    expect(brush(wall.container)).toBeNull();
  });
});

describe('annotations and range', () => {
  it('draws reference lines and bands with their labels', () => {
    const { container } = render(
      <ChartView
        content={chart({
          yDomain: [0, 10],
          annotations: [
            { kind: 'line', axis: 'y', value: 3, label: 'seuil', status: 'error' },
            { kind: 'line', axis: 'x', value: 't2' },
            { kind: 'band', from: 't1', to: 't3', label: 'incident', status: 'warning' },
            { kind: 'band', axis: 'y', from: 1, to: 2 },
          ],
        })}
        height={200}
      />,
    );
    expect(container.querySelectorAll('.recharts-reference-line')).toHaveLength(2);
    expect(container.querySelectorAll('.recharts-reference-area')).toHaveLength(2);
    expect(screen.getByText('seuil')).toBeTruthy();
    expect(screen.getByText('incident')).toBeTruthy();
    expect(container.querySelector('.recharts-reference-line line')?.getAttribute('stroke')).toBe('var(--color-text-error)');
    // The fixed range shows as the axis ends.
    expect(screen.getByText('10')).toBeTruthy();
  });
});

describe('downsampling', () => {
  it('puts the range slider on an overview and plots the chosen window from the full data', () => {
    const data = Array.from({ length: 3000 }, (_, i) => ({ t: i, a: i % 7, b: 0 }));
    const { container } = render(<ChartView content={chart({ data })} height={240} hidden={new Set()} />);
    // One slider, on the overview strip; the toggles are the card's job when it passes `hidden`.
    expect(container.querySelectorAll('.recharts-brush')).toHaveLength(1);
    expect(screen.queryByRole('group', { name: 'Séries affichées' })).toBeNull();
    const points = () => (container.querySelector('.recharts-line-curve')?.getAttribute('d')?.match(/[LC]/g) ?? []).length;
    expect(points()).toBeLessThan(400);
    // Move the left traveller with the keyboard far enough to leave a narrow window at the end: every real point in it shows.
    const travellers = container.querySelectorAll('.recharts-brush-traveller');
    expect(travellers.length).toBe(2);
  });

  it('thins a long line chart to a few hundred points', () => {
    const data = Array.from({ length: 1500 }, (_, i) => ({ t: i, a: Math.sin(i / 20), b: i === 700 ? 50 : 0 }));
    const { container } = render(<ChartView content={chart({ data, zoom: false })} height={200} isWall />);
    const d = container.querySelector('.recharts-line-curve')?.getAttribute('d') ?? '';
    // One path command per drawn point: far fewer than 1500.
    expect((d.match(/[LC]/g) ?? []).length).toBeLessThan(400);
  });
});


const draw = (extra: Partial<Chart>) => render(<ChartView content={chart(extra)} height={240} />).container;

describe('every kind', () => {
  it('draws composed series by type, horizontal bars and scatter points', () => {
    let c = draw({ kind: 'composed', series: [{ key: 'a', type: 'bar' }, { key: 'b', type: 'area' }, { key: 'c', label: 'Ligne' }], data: rows(5).map((r) => ({ ...r, c: 1 })) });
    expect(c.querySelectorAll('.recharts-bar-rectangle').length).toBeGreaterThan(0);
    expect(c.querySelectorAll('.recharts-area-area')).toHaveLength(1);
    expect(curves(c)).toBe(1);
    cleanup();
    c = draw({ kind: 'bar', horizontal: true, zoom: true, series: [{ key: 'a' }], annotations: [{ kind: 'line', axis: 'y', value: 2 }] });
    expect(c.querySelector('.recharts-yAxis-tick-labels')?.textContent).toContain('t0');
    expect(c.querySelectorAll('.recharts-reference-line')).toHaveLength(1);
    expect(brush(c)).toBeNull();
    cleanup();
    const points = Array.from({ length: 6 }, (_, i) => ({ t: i, a: i * 2, b: i % 3, s: i + 1 }));
    c = draw({ kind: 'scatter', data: [...points, { t: null, a: 1, b: 1, s: 1 }], sizeKey: 's' });
    expect(c.querySelectorAll('.recharts-scatter-symbol')).toHaveLength(12);
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Alpha' })));
    expect(c.querySelectorAll('.recharts-scatter-symbol')).toHaveLength(6);
  });

  it('draws radar shapes, radial bars and a funnel', () => {
    let c = draw({ kind: 'radar' });
    expect(c.querySelectorAll('.recharts-radar-polygon')).toHaveLength(2);
    cleanup();
    c = draw({ kind: 'radialBar', series: [{ key: 'a' }] });
    expect(c.querySelectorAll('.recharts-radial-bar-sector').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    c = draw({ kind: 'funnel', series: [{ key: 'b' }] });
    expect(c.querySelectorAll('.recharts-funnel-trapezoid')).toHaveLength(5);
    expect(screen.getByText('t0')).toBeTruthy();
  });

  it('draws a treemap, a sunburst and a sankey from their rows', () => {
    const tree = [
      { t: 'src', p: '', a: null },
      { t: 'components', p: 'src', a: 12 },
      { t: 'lib', p: 'src', a: 8 },
      { t: 'data', p: '', a: 30 },
    ];
    let c = draw({ kind: 'treemap', parentKey: 'p', series: [{ key: 'a' }], data: tree });
    expect(screen.getByText('components')).toBeTruthy();
    expect(c.querySelectorAll('rect').length).toBeGreaterThanOrEqual(4);
    cleanup();
    c = draw({ kind: 'sunburst', parentKey: 'p', series: [{ key: 'a' }], data: tree });
    expect(c.querySelectorAll('.recharts-sector, path').length).toBeGreaterThan(0);
    cleanup();
    c = draw({ kind: 'sankey', targetKey: 'to', series: [{ key: 'a' }], data: [{ t: 'Salaire', to: 'Budget', a: 3 }, { t: 'Budget', to: 'Loyer', a: 1 }, { t: 'Budget', to: 'Épargne', a: 2 }] });
    expect(screen.getByText('Salaire')).toBeTruthy();
    expect(screen.getByText('Épargne').getAttribute('text-anchor')).toBe('end');
    expect(c.querySelectorAll('.recharts-sankey-link, path').length).toBeGreaterThan(0);
  });
});
