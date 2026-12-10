// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, afterEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { FigureContent } from '@/lib/board/schema';
import { FigureView, niceStep } from './figure';
import { labelPoint } from './figure-geo';
import { projectLat } from './geo';

afterEach(cleanup);

// The heavy bodies load on demand; importing them up front keeps each test's wait short even on a cold run.
beforeAll(async () => {
  await import('./figure-geo');
});


type Figure = z.infer<typeof FigureContent>;
const view = { xMin: 0, xMax: 10, yMin: 0, yMax: 5 };

describe('niceStep', () => {
  it.each([
    [10, 1],
    [4, 0.5],
    [100, 10],
    [24, 2],
    [50, 5],
  ])('picks a round step for a range of %s', (range, step) => {
    expect(niceStep(range)).toBe(step);
  });
});

describe('FigureView', () => {
  it('draws every shape kind with theme colors and labels', () => {
    const content: Figure = {
      type: 'figure',
      view: { ...view, axes: true, grid: true },
      shapes: [
        { kind: 'point', x: 1, y: 1, label: 'A', color: 'error' },
        { kind: 'segment', from: [0, 0], to: [2, 2], label: 's', dashed: true },
        { kind: 'vector', from: [0, 0], to: [3, 1], label: 'v', color: 12 },
        { kind: 'line', through: [[0, 1], [1, 2]], label: 'd', dashed: true },
        { kind: 'circle', center: [5, 2], r: 1, fill: true, label: 'c' },
        { kind: 'polygon', points: [[6, 0], [7, 0], [7, 1]], fill: true, label: 'p' },
        { kind: 'polygon', points: [[8, 0], [9, 0], [9, 1]] },
        { kind: 'polyline', points: [[0, 4], [1, 3], [2, 4]], label: 'q' },
        { kind: 'circle', center: [1, 4], r: 0.5 },
        { kind: 'text', x: 5, y: 4, text: 'Titre' },
        { kind: 'text', x: 5, y: 3, text: 'Coloré', color: 1 },
      ],
    };
    const { container } = render(<FigureView content={content} size="md" label="Repère" />);
    expect(container.querySelector('circle[fill="var(--color-text-error)"]')).toBeTruthy();
    // Palette indexes wrap around the 10 series colors.
    expect(container.querySelector('polygon[fill="var(--color-data-categorical-purple)"]')).toBeTruthy();
    expect(container.querySelectorAll('line[stroke-dasharray]')).toHaveLength(2);
    expect(container.querySelectorAll('polygon')).toHaveLength(3);
    expect(container.querySelector('polyline')).toBeTruthy();
    expect(container.querySelectorAll('ellipse')).toHaveLength(2);
    for (const label of ['A', 's', 'v', 'd', 'c', 'p', 'q', 'Titre', 'Coloré']) expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText('Titre').getAttribute('fill')).toBe('var(--color-text-primary)');
    // Tick labels on the axes, except at the origin where both axes cross.
    expect(screen.getAllByText('5').length).toBeGreaterThan(0);
  });

  it('stretches circles on an unequal view and keeps them round on an equal one', () => {
    const shapes: Figure['shapes'] = [{ kind: 'circle', center: [5, 2.5], r: 1 }];
    const { container } = render(<FigureView content={{ type: 'figure', view, shapes }} size="sm" label="F" />);
    const e = container.querySelector('ellipse')!;
    expect(e.getAttribute('rx')).not.toBe(e.getAttribute('ry'));
    cleanup();
    const round = render(<FigureView content={{ type: 'figure', view: { ...view, equalAspect: true }, shapes }} size="sm" label="F" />);
    const r = round.container.querySelector('ellipse')!;
    expect(Number(r.getAttribute('rx'))).toBeCloseTo(Number(r.getAttribute('ry')));
  });

  it('keeps one scale for both axes when a very flat view hits the minimum height', () => {
    const { container } = render(<FigureView content={{ type: 'figure', view: { xMin: 0, xMax: 1000, yMin: 0, yMax: 1, equalAspect: true }, shapes: [{ kind: 'circle', center: [500, 0.5], r: 0.4 }] }} size="md" label="F" />);
    const e = container.querySelector('ellipse')!;
    expect(Number(e.getAttribute('rx'))).toBeCloseTo(Number(e.getAttribute('ry')));
  });

  it('uses the description as the accessible name when given', () => {
    render(<FigureView content={{ type: 'figure', view, shapes: [{ kind: 'point', x: 1, y: 1 }], description: 'Un point' }} size="lg" label="F" />);
    expect(screen.getByRole('img', { name: 'F : Un point' })).toBeTruthy();
  });

  it('keeps every tick label inside the drawing when the axes sit on the bottom and left edges', () => {
    const { container } = render(<FigureView content={{ type: 'figure', view: { xMin: 0, xMax: 1000, yMin: 0, yMax: 1000, axes: true }, shapes: [] }} size="md" label="F" />);
    const [, , width, height] = container.querySelector('svg')!.getAttribute('viewBox')!.split(' ').map(Number);
    const labels = [...container.querySelectorAll('text')];
    expect(labels.length).toBeGreaterThan(10);
    for (const label of labels) {
      const x = Number(label.getAttribute('x'));
      const y = Number(label.getAttribute('y'));
      expect(y).toBeLessThanOrEqual(height!);
      expect(y).toBeGreaterThan(0);
      expect(x).toBeLessThanOrEqual(width!);
    }
    // A y label is right-aligned on x: "1 000" needs about four font sizes to its left.
    const yLabels = labels.filter((label) => label.getAttribute('text-anchor') === 'end').map((label) => Number(label.getAttribute('x')));
    expect(Math.min(...yLabels)).toBeGreaterThanOrEqual(40);
  });

  it('places the axes on the view edge when 0 is out of range', () => {
    const { container } = render(<FigureView content={{ type: 'figure', view: { xMin: 2, xMax: 4, yMin: 2, yMax: 4, axes: true }, shapes: [] }} size="md" label="F" />);
    expect(container.querySelectorAll('line')).toHaveLength(2);
    expect(screen.getByRole('img', { name: /Figure de 0 élément,/ })).toBeTruthy();
  });
});

describe('maps', () => {
  it('projects latitudes', () => {
    expect(projectLat(45, 'equirect')).toBe(45);
    expect(projectLat(0, 'mercator')).toBeCloseTo(0);
    expect(projectLat(60, 'mercator')).toBeGreaterThan(60);
    // Clamped near the poles, so polar rings stay finite.
    expect(Number.isFinite(projectLat(90, 'mercator'))).toBe(true);
  });

  it('labels a country at its mainland', () => {
    expect(labelPoint({ iso: 'X', name: 'X', polygons: [[[0, 0, 1, 0, 1, 1]], [[10, 10, 20, 10, 20, 20, 10, 20]]] })).toEqual([15, 15]);
  });

  it('loads the country outlines only for a map and fills region shapes', async () => {
    const content: Figure = {
      type: 'figure',
      view: { geo: { projection: 'mercator', region: 'europe' } },
      shapes: [
        { kind: 'region', iso: 'FRA', color: 'ok', label: '98 %' },
        { kind: 'region', iso: 'ZZZ', color: 1, label: 'inconnu' },
        { kind: 'point', x: 2.35, y: 48.86, label: 'Paris' },
      ],
    };
    const { container } = render(<FigureView content={content} size="md" label="Couverture" />);
    expect(screen.getByRole('img', { name: /^Couverture : Carte, longitudes de -25 à 45, latitudes de 34 à 72, 2 pays colorés \(98 %, inconnu\)/ })).toBeTruthy();
    await waitFor(() => expect(container.querySelector('[data-iso="FRA"]')).toBeTruthy());
    expect(container.querySelector('[data-iso="FRA"]')?.getAttribute('fill')).toBe('var(--color-text-success)');
    expect(container.querySelector('[data-iso="DEU"]')?.getAttribute('fill')).toBe('var(--color-background-muted)');
    expect(screen.getByText('98 %')).toBeTruthy();
    expect(screen.queryByText('inconnu')).toBeNull();
    expect(screen.getByText('Paris')).toBeTruthy();
  });

  it('draws a world map without regions and no map for a plain figure', async () => {
    const { container } = render(<FigureView content={{ type: 'figure', view: { geo: { projection: 'equirect' } }, shapes: [] }} size="sm" label="Monde" />);
    expect(screen.getByRole('img', { name: 'Monde : Carte, longitudes de -180 à 180, latitudes de -58 à 84' })).toBeTruthy();
    await waitFor(() => expect(container.querySelectorAll('[data-iso]').length).toBeGreaterThan(150));
    cleanup();
    const plain = render(<FigureView content={{ type: 'figure', view, shapes: [] }} size="sm" label="Plan" />);
    expect(plain.container.querySelector('[data-geo]')).toBeNull();
  });
});
