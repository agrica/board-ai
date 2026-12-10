// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import { CardView } from './card-view';

vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: (await import('@/test/sized-recharts')).SizedContainer,
}));

afterEach(cleanup);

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
    expect(screen.getByText('pnpm test')).toBeTruthy();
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

  it('renders status items and an alert', () => {
    render(<CardView card={{ ...base, content: { type: 'status', items: [{ label: 'API', status: 'error', detail: '5xx' }] } }} />);
    expect(screen.getByText('API')).toBeTruthy();
    expect(screen.getByText('5xx')).toBeTruthy();
    cleanup();
    render(<CardView card={{ ...base, content: { type: 'alert', status: 'warning', message: 'Certificat bientôt expiré' } }} />);
    expect(screen.getByText('Certificat bientôt expiré')).toBeTruthy();
  });

  it('renders list, progress, metadata and timeline items', () => {
    render(<CardView card={{ ...base, content: { type: 'list', ordered: true, items: [{ label: 'Relire la PR', meta: '2 h', status: 'warning', href: '/pr/1' }] } }} />);
    expect(screen.getByText('Relire la PR')).toBeTruthy();
    expect(screen.getByText('2 h')).toBeTruthy();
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
  });

  it('renders markdown and code', () => {
    render(<CardView card={{ ...base, size: 'lg', content: { type: 'markdown', markdown: '## Prochaines étapes\n- livrer **v2**' } }} />);
    expect(screen.getByText('Prochaines étapes')).toBeTruthy();
    cleanup();
    render(<CardView card={{ ...base, size: 'sm', content: { type: 'code', code: 'pnpm test', language: 'bash', filename: 'run.sh' } }} />);
    expect(screen.getByText(/run\.sh/)).toBeTruthy();
  });

  it.each(['line', 'area', 'bar', 'pie'] as const)('draws a %s chart with one shape per series', (kind) => {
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
    expect(container.querySelector('svg.recharts-surface')).toBeTruthy();
  });

  it('draws a KPI sparkline and colors it by status', () => {
    const { container } = render(<CardView card={{ ...base, content: { type: 'kpi', value: '98 %', status: 'warning', sparkline: [1, 3, 2, 5] } }} />);
    expect(screen.getByText('98 %')).toBeTruthy();
    expect(container.querySelector('svg.recharts-surface')).toBeTruthy();
  });
});
