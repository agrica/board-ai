// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import { CardView, SCROLL_SLACK } from './card-view';
import { SCROLL_HEIGHT } from './status';

vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: (await import('@/test/sized-recharts')).SizedContainer,
}));

afterEach(cleanup);

// The heavy bodies load on demand; importing them up front keeps each test's wait short even on a cold run.
beforeAll(async () => {
  await import('./chart');
});


const base = { id: 'c', title: 'Titre', updatedAt: '2026-12-10T08:00:00Z' } as const;

describe('CardView', () => {
  it('renders a KPI with its unit, delta, status and source', () => {
    const card: CardT = {
      ...base,
      title: 'Tests',
      source: 'pnpm test',
      tone: 'success',
      content: { type: 'kpi', value: 1284, unit: 'tests', delta: { value: '+12', direction: 'up' }, status: 'ok' },
    };
    render(<CardView card={card} />);
    expect(screen.getByRole('heading', { name: 'Tests' })).toBeTruthy();
    // Testing Library normalizes the narrow no-break spaces of French number formatting to plain spaces.
    expect(screen.getByText(/^1\s284$/)).toBeTruthy();
    expect(screen.getByText('tests')).toBeTruthy();
    expect(screen.getByText('▲ +12')).toBeTruthy();
    // The tone's meaning is spelled out next to the source, not only shown as a colored dot.
    expect(screen.getByText('Tout va bien · pnpm test')).toBeTruthy();
  });

  it('renders table cells with their format', () => {
    const card: CardT = {
      ...base,
      content: {
        type: 'table',
        columns: [
          { key: 'name', header: 'Service' },
          { key: 'rate', header: 'Erreurs', format: 'percent' },
          { key: 'state', header: 'État', format: 'status' },
        ],
        rows: [
          { name: 'api', rate: 0.25, state: 'warning' },
          { name: 'db', rate: null, state: 'ok' },
        ],
      },
    };
    render(<CardView card={card} />);
    expect(screen.getByText('api')).toBeTruthy();
    expect(screen.getByText(/^25\s%$/)).toBeTruthy();
    expect(screen.getAllByText('Attention').length).toBeGreaterThan(0);
    expect(screen.getByText('—')).toBeTruthy();
  });

  it('renders status items with their status as visible text, timestamped or not, and an alert', () => {
    render(
      <CardView
        card={{
          ...base,
          content: {
            type: 'status',
            items: [
              { label: 'API', status: 'error', detail: '5xx' },
              { label: 'DB', status: 'ok', updatedAt: '2026-12-10T07:59:00Z' },
            ],
          },
        }}
      />,
    );
    expect(screen.getByText('API')).toBeTruthy();
    expect(screen.getByText('5xx')).toBeTruthy();
    expect(screen.getByText('Erreur')).toBeTruthy();
    // The timestamp used to replace the status text: both must now be visible.
    expect(screen.getByText('OK')).toBeTruthy();
    cleanup();
    render(<CardView card={{ ...base, content: { type: 'alert', status: 'warning', message: 'Certificat bientôt expiré' } }} />);
    expect(screen.getByText('Certificat bientôt expiré')).toBeTruthy();
  });

  it('renders list, progress, metadata and timeline items', () => {
    render(<CardView card={{ ...base, content: { type: 'list', ordered: true, items: [{ label: 'Relire la PR', meta: '2 h', status: 'warning', href: '/pr/1' }] } }} />);
    expect(screen.getByText('Relire la PR')).toBeTruthy();
    expect(screen.getByText('2 h')).toBeTruthy();
    expect(screen.getByText('Attention')).toBeTruthy();
    cleanup();

    render(<CardView card={{ ...base, content: { type: 'progress', items: [{ label: 'Sprint', value: 21, max: 34, valueLabel: '21 / 34' }, { label: 'Disque', value: 90, status: 'error' }] } }} />);
    expect(screen.getByText('21 / 34')).toBeTruthy();
    expect(screen.getByText('Disque')).toBeTruthy();
    cleanup();

    render(<CardView card={{ ...base, content: { type: 'metadata', columns: 2, items: [{ label: 'Branche', value: 'main' }] } }} />);
    expect(screen.getByText('main')).toBeTruthy();
    cleanup();

    render(<CardView card={{ ...base, content: { type: 'timeline', events: [{ time: 'J-3', label: 'Gel du code' }, { time: '2026-12-10T08:00:00Z', label: 'Livraison', status: 'ok' }] } }} />);
    expect(screen.getByText('J-3')).toBeTruthy();
    expect(screen.getByText('Livraison')).toBeTruthy();
    expect(screen.getByText('OK')).toBeTruthy();
    // An event without a status gets no label rather than a misleading "Inconnu".
    expect(screen.queryByText('Inconnu')).toBeNull();
  });

  it('makes scrollable bodies keyboard-focusable regions named after the card', () => {
    render(<CardView card={{ ...base, title: 'Tâches', content: { type: 'list', items: [{ label: 'Relire la PR' }] } }} />);
    const region = screen.getByRole('region', { name: 'Tâches' });
    expect(region.getAttribute('tabindex')).toBe('0');
  });

  it('keeps a table inside its scroll box instead of bleeding past it', () => {
    // The Astryx table bleeds by the --container-padding-* of the Card around it: inside the
    // scroll box that bleed overflowed and drew a horizontal scrollbar on every table card.
    render(<CardView card={{ ...base, title: 'Lots', content: { type: 'table', columns: [{ key: 'a', header: 'A' }], rows: [{ a: 'x' }] } }} />);
    const region = screen.getByRole('region', { name: 'Lots' });
    expect(region.style.getPropertyValue('--container-padding-inline-start')).toBe('0px');
    expect(region.style.getPropertyValue('--container-padding-inline-end')).toBe('0px');
  });

  it('spells out the card tone and omits an absent source', () => {
    render(<CardView card={{ ...base, tone: 'error', content: { type: 'metadata', items: [{ label: 'Branche', value: 'main' }] } }} />);
    // The dot's tooltip holds the label too; the visible footer text is what matters here.
    expect(screen.getByText('Problème', { selector: '[data-type="supporting"]' })).toBeTruthy();
    cleanup();
    const { container } = render(<CardView card={{ ...base, content: { type: 'metadata', items: [{ label: 'Branche', value: 'main' }] } }} />);
    expect(container.querySelectorAll('[data-type="supporting"]:not(.astryx-timestamp)')).toHaveLength(0);
  });

  it('re-renders only when the card changes', () => {
    const card: CardT = { ...base, content: { type: 'kpi', value: 1 } };
    const { rerender } = render(<CardView card={card} />);
    rerender(<CardView card={{ ...card, content: { type: 'kpi', value: 2 } }} />);
    // Same id and updatedAt: the store did not write this card, so the old render is kept.
    expect(screen.getByText('1')).toBeTruthy();
    rerender(<CardView card={{ ...card, updatedAt: '2026-12-10T09:00:00Z', content: { type: 'kpi', value: 2 } }} />);
    expect(screen.getByText('2')).toBeTruthy();
  });

  it('renders markdown and code', () => {
    render(<CardView card={{ ...base, size: 'lg', content: { type: 'markdown', markdown: '## Prochaines étapes\n- livrer **v2**' } }} />);
    expect(screen.getByText('Prochaines étapes')).toBeTruthy();
    cleanup();
    render(<CardView card={{ ...base, size: 'sm', content: { type: 'code', code: 'pnpm test', language: 'bash', filename: 'run.sh' } }} />);
    expect(screen.getByText(/run\.sh/)).toBeTruthy();
  });

  const shapes = { line: '.recharts-line-curve', area: '.recharts-area-area', bar: '.recharts-bar-rectangles', pie: '.recharts-pie-sector' } as const;

  it.each(['line', 'area', 'bar', 'pie'] as const)('draws a %s chart with one shape per series', async (kind) => {
    const { container } = render(
      <CardView
        card={{
          ...base,
          content: {
            type: 'chart',
            kind,
            x: 'day',
            unit: 'ms',
            stacked: kind === 'bar',
            series: kind === 'pie' ? [{ key: 'p50' }] : [{ key: 'p50', label: 'p50' }, { key: 'p95' }],
            data: [
              { day: 'lun', p50: 40, p95: 150 },
              { day: 'mar', p50: 45, p95: 170 },
            ],
          },
        }}
      />,
    );
    // A pie draws one sector per data row; the other kinds one shape per series. recharts loads on demand.
    await waitFor(() => expect(container.querySelectorAll(shapes[kind])).toHaveLength(2));
  });

  it('draws a KPI sparkline and colors it by status', async () => {
    const { container } = render(<CardView card={{ ...base, content: { type: 'kpi', value: '98 %', status: 'warning', sparkline: [1, 3, 2, 5] } }} />);
    expect(screen.getByText('98 %')).toBeTruthy();
    await waitFor(() => expect(container.querySelector('.recharts-area-curve')?.getAttribute('stroke')).toBe('var(--color-text-warning)'));
    cleanup();
    const ok = render(<CardView card={{ ...base, content: { type: 'kpi', value: 3, sparkline: [1, 2] } }} />);
    await waitFor(() => expect(ok.container.querySelector('.recharts-area-curve')?.getAttribute('stroke')).toBe('var(--color-data-categorical-blue)'));
  });
});


const height = (h: number) => Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => h });
const list = (n: number): CardT => ({ id: 'l', title: 'Liste', updatedAt: '2026-12-10T08:00:00Z', content: { type: 'list', items: Array.from({ length: n }, (_, i) => ({ label: 'item ' + i })) } });

describe('scroll box slack', () => {
  const realRO = globalThis.ResizeObserver;
  afterEach(() => {
    globalThis.ResizeObserver = realRO;
    delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
  });

  it('grows instead of scrolling when the content passes the height by less than a row', () => {
    globalThis.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
    height(SCROLL_HEIGHT.md + 2);
    render(<CardView card={list(7)} />);
    expect(screen.getByRole('region', { name: 'Liste' }).style.maxHeight).toBe('');
    cleanup();
    height(SCROLL_HEIGHT.md + SCROLL_SLACK + 1);
    render(<CardView card={list(30)} />);
    expect(screen.getByRole('region', { name: 'Liste' }).style.maxHeight).toBe(SCROLL_HEIGHT.md + 'px');
  });
});
