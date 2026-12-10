// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import type { TimelineContent } from '@/lib/board/schema';
import { CardView } from './card-view';
import { clipLabel, labelWidth, layoutEvents, TimelineAxis, timeStep } from './timeline-axis';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Timeline = z.infer<typeof TimelineContent>;
const H = 3_600_000;
const events: Timeline['events'] = [
  { time: '2026-12-10T08:00:00Z', end: '2026-12-10T12:00:00Z', label: 'Build', lane: 'CI', status: 'ok' },
  { time: '2026-12-10T09:00:00Z', end: '2026-12-10T10:00:00Z', label: 'Lint', lane: 'CI' },
  { time: 'ignored', start: '2026-12-10T11:00:00Z', label: 'Revue', lane: 'QA', status: 'warning', description: 'à relire' },
  { time: '2026-12-10T14:00:00Z', label: 'Prod', lane: 'Ops' },
];
const timeline = (list = events): Timeline => ({ type: 'timeline', scale: 'time', events: list });

describe('timeStep', () => {
  it('picks a round step for about six ticks', () => {
    expect(timeStep(6 * H)).toBe(H);
    expect(timeStep(30 * 60_000)).toBe(5 * 60_000);
    expect(timeStep(10 * 24 * H)).toBe(2 * 24 * H);
    expect(timeStep(100 * 365 * 24 * H)).toBe(365 * 24 * H);
  });
});

const pair = (label: string): Timeline['events'] => [
  { time: '2026-12-10T08:00:00Z', label },
  { time: '2026-12-10T08:20:00Z', label: 'B' },
];

describe('layoutEvents', () => {
  it('keeps lanes in order of appearance and stacks overlapping events', () => {
    const { lanes, rows, placed } = layoutEvents(events, 60_000);
    expect(lanes).toEqual(['CI', 'QA', 'Ops']);
    // Build and Lint overlap in CI: two rows there.
    expect(rows).toEqual([2, 1, 1]);
    expect(placed.find((p) => p.event.label === 'Lint')?.row).toBe(1);
    expect(placed.find((p) => p.event.label === 'Revue')?.end).toBeNull();
  });

  it('claims room for each label from its length, so a long label pushes the next event to a new row', () => {
    // One unit per minute: a 1-char label claims about 16 minutes, a 30-char one well over 20.
    expect(layoutEvents(pair('A'), 60_000).rows).toEqual([1]);
    expect(layoutEvents(pair('A'.repeat(30)), 60_000).rows).toEqual([2]);
  });

  it('cuts labels with an ellipsis', () => {
    expect(clipLabel('court', 10)).toBe('court');
    expect(clipLabel('Intégration continue', 10)).toBe('Intégrati…');
    expect(labelWidth('x'.repeat(100))).toBe(labelWidth('x'.repeat(40)));
  });

  it('drops events without an ISO start', () => {
    expect(layoutEvents([{ time: 'J-3', label: 'x' }], 1).placed).toHaveLength(0);
  });
});

describe('TimelineAxis', () => {
  it('draws bars, milestones, lanes and a list for screen readers', () => {
    const { container } = render(<TimelineAxis content={timeline()} size="md" label="Livraison" />);
    expect(screen.getByRole('img', { name: 'Livraison : frise de 4 événements' })).toBeTruthy();
    expect(container.querySelectorAll('[data-event="bar"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-event="milestone"]')).toHaveLength(2);
    expect(screen.getAllByText('CI').length).toBeGreaterThan(0);
    expect(screen.getByText(/Revue · .* · QA · Attention · à relire/, { selector: 'li' })).toBeTruthy();
  });

  it('marks now when it falls in the range and moves it as time passes', () => {
    vi.useFakeTimers({ now: new Date('2026-12-10T10:30:00Z') });
    const { container } = render(<TimelineAxis content={timeline()} size="md" label="Livraison" />);
    act(() => vi.advanceTimersByTime(0));
    const line = () => container.querySelector('[data-now] line')?.getAttribute('x1');
    const first = line();
    expect(first).toBeTruthy();
    act(() => vi.advanceTimersByTime(30 * 60_000));
    expect(Number(line())).toBeGreaterThan(Number(first));
    cleanup();
    vi.setSystemTime(new Date('2027-06-01T00:00:00Z'));
    const later = render(<TimelineAxis content={timeline()} size="md" label="Livraison" />);
    act(() => vi.advanceTimersByTime(0));
    expect(later.container.querySelector('[data-now]')).toBeNull();
  });

  it('frames a single milestone and long ranges with date ticks, without lanes', () => {
    const one = render(<TimelineAxis content={timeline([{ time: '2026-12-10T08:00:00Z', label: 'Seul' }])} size="sm" label="Un" />);
    expect(one.getByRole('img', { name: 'Un : frise de 1 événement' })).toBeTruthy();
    cleanup();
    const long = render(<TimelineAxis content={timeline([{ time: '2026-01-01', end: '2026-03-01', label: 'T1' }])} size="sm" label="Trimestre" />);
    expect(long.container.querySelectorAll('text').length).toBeGreaterThan(3);
    cleanup();
    const none = render(<TimelineAxis content={timeline([{ time: 'J-3', label: 'x' }])} size="sm" label="Vide" />);
    expect(none.container.querySelector('svg')).toBeNull();
  });

  it('names long lanes in full in a tooltip and draws a label near the right edge left of its mark', () => {
    const { container } = render(
      <TimelineAxis
        content={timeline([
          { time: '2026-12-10T08:00:00Z', label: 'Début', lane: 'Intégration continue' },
          { time: '2026-12-10T18:00:00Z', label: 'Mise en production finale', lane: 'Ops' },
        ])}
        size="md"
        label="Plan"
      />,
    );
    const lane = [...container.querySelectorAll('text')].find((t) => t.querySelector('title')?.textContent === 'Intégration continue');
    expect(lane?.textContent).toMatch(/…$/);
    const last = [...container.querySelectorAll('[data-event] text')].find((t) => t.textContent === 'Mise en production finale');
    expect(last?.getAttribute('text-anchor')).toBe('end');
    const first = [...container.querySelectorAll('[data-event] text')].find((t) => t.textContent === 'Début');
    expect(first?.getAttribute('text-anchor')).toBe('start');
  });

  it('draws at the measured width of its card', () => {
    let notify: ((entries: { contentRect: { width: number } }[]) => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: typeof notify) {
          notify = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const { container } = render(<TimelineAxis content={timeline()} size="md" label="Livraison" />);
    act(() => notify?.([{ contentRect: { width: 360 } }]));
    expect(container.querySelector('svg')?.getAttribute('viewBox')).toMatch(/^0 0 360 /);
  });

  it('is what a timeline card shows on the time scale', () => {
    render(<CardView card={{ id: 't', title: 'Plan', updatedAt: '2026-12-10T08:00:00Z', content: timeline() }} />);
    expect(screen.getByRole('img', { name: /^Plan : frise/ })).toBeTruthy();
  });
});
