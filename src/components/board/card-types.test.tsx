// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import { CardView, HIGHLIGHT_MS } from './card-view';

vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: (await import('@/test/sized-recharts')).SizedContainer,
}));

// Resolve the async mock once up front: two lazy bodies (gauge, chart) importing it at the same moment can otherwise
// read the mock while its factory is still running, and see no exports at all.
beforeAll(async () => {
  await import('recharts');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// The heavy bodies load on demand; importing them up front keeps each test's wait short even on a cold run.
beforeAll(async () => {
  await Promise.all([import('./chart'), import('./math'), import('./gauge'), import('./figure')]);
});


const base = { id: 'c', title: 'Titre', updatedAt: '2026-12-10T08:00:00Z' } as const;
const logLines = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `ligne ${i}` }));
const rowOf = (text: string) => screen.getAllByText(text).map((el) => el.parentElement);
const logCard = (n: number, at: string): CardT => ({ ...base, title: 'Journal', updatedAt: at, content: { type: 'log', follow: true, lines: logLines(n) } });

describe('new card types', () => {
  it('renders markdown math as MathML and keeps the prose', async () => {
    const { container } = render(<CardView card={{ ...base, content: { type: 'markdown', markdown: 'Aire $\\pi r^2$ ici.\n\n$$\n\\frac{a}{b}\n$$' } }} />);
    // KaTeX is loaded on demand, the first time a text holds a formula.
    await waitFor(() => expect(container.querySelectorAll('math')).toHaveLength(2));
    const maths = container.querySelectorAll('math');
    expect(maths).toHaveLength(2);
    expect(maths[0]!.querySelector('mi')?.textContent).toBe('π');
    expect(maths[1]!.getAttribute('display')).toBe('block');
    expect(maths[1]!.querySelector('mfrac')).toBeTruthy();
    expect(screen.getByText(/Aire/)).toBeTruthy();
  });

  it('falls back to the source for a broken markdown formula', async () => {
    const { container } = render(<CardView card={{ ...base, content: { type: 'markdown', markdown: 'Voir $\\frac{a$ ici' } }} />);
    expect(await screen.findByText('$\\frac{a$')).toBeTruthy();
    expect(container.querySelector('math')).toBeNull();
  });

  it('renders a math card with its caption, and the error for an invalid formula', async () => {
    const { container } = render(<CardView card={{ ...base, content: { type: 'math', latex: 'e^{i\\pi}+1=0', caption: 'Identité d’Euler' } }} />);
    expect(await screen.findByText('Identité d’Euler')).toBeTruthy();
    expect(container.querySelector('math[display="block"]')).toBeTruthy();
    cleanup();
    const broken = render(<CardView card={{ ...base, content: { type: 'math', latex: '\\frac{a' } }} />);
    expect(await screen.findByText(/^Formule invalide/)).toBeTruthy();
    expect(broken.container.querySelector('math')).toBeNull();
  });

  it.each([
    ['\\href{javascript:alert(1)}{clic}'],
    ['\\url{https://evil.example}'],
    ['<script>alert(1)</script>'],
    ['\\htmlClass{x}{y} \\htmlData{onclick=alert(1)}{z}'],
  ])('neutralizes %s in a formula', async (latex) => {
    const { container } = render(<CardView card={{ ...base, content: { type: 'math', latex } }} />);
    await waitFor(() => expect(container.querySelector('math') ?? screen.queryByText(/^Formule invalide/)).toBeTruthy());
    expect(container.querySelector('a, script, [href], [onclick], [class~="x"]')).toBeNull();
    // The source survives only as text (the MathML annotation), escaped, never as markup.
    expect(container.innerHTML).not.toMatch(/<a[\s>]|<script|\shref=|\sonclick=/i);
  });

  it('passes the code options to the code block', () => {
    const { container } = render(
      <CardView card={{ ...base, content: { type: 'code', code: '@@ -1 +1 @@\n-a\n+b\nc', language: 'ts', diff: true, lineNumbers: true, startLine: 10, highlightLines: [12] } }} />,
    );
    const lines = [...container.querySelectorAll('[data-line]')];
    expect(lines.map((l) => l.getAttribute('data-line'))).toEqual(['10', '11', '12', '13']);
    expect(lines.map((l) => l.getAttribute('data-diff'))).toEqual(['header', 'removed', 'added', null]);
  });

  it('draws gauges with their value and status as text', async () => {
    const { container } = render(
      <CardView
        card={{
          ...base,
          content: {
            type: 'gauge',
            items: [
              { label: 'CPU', value: 92, unit: '%', thresholds: [{ at: 0, status: 'ok' }, { at: 90, status: 'error' }], caption: 'pic' },
              { label: 'Mémoire', value: 140, min: 0, max: 100 },
            ],
          },
        }}
      />,
    );
    // The gauge loads with recharts (a dynamic import): give it time on a loaded machine.
    expect(await screen.findByText('92 %', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText('Erreur')).toBeTruthy();
    expect(screen.getByText('pic')).toBeTruthy();
    // An out-of-range value is printed as is; the arc is clamped to the full scale.
    expect(screen.getByText('140')).toBeTruthy();
    expect(container.querySelectorAll('.recharts-pie-sector').length).toBeGreaterThanOrEqual(3);
    expect(container.querySelector('path[fill="var(--color-text-error)"]')).toBeTruthy();
    // Each gauge is an image, not an empty Tab stop.
    expect(container.querySelector('svg[tabindex]')).toBeNull();
    expect(screen.getByRole('img', { name: /^CPU : 92 %/ })).toBeTruthy();
  });

  it('renders log lines with their level spelled out', () => {
    render(
      <CardView
        card={{
          ...base,
          title: 'Journal',
          content: { type: 'log', follow: true, lines: [{ text: 'démarrage', level: 'info', time: '09:00' }, { text: 'boom', level: 'error' }, { text: 'détail', level: 'debug' }, { text: 'brut' }] },
        }}
      />,
    );
    const log = screen.getByRole('log', { name: 'Journal' });
    expect(log.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByText('boom')).toBeTruthy();
    expect(log.getAttribute('aria-relevant')).toBe('additions');
    expect(screen.getByText('ERREUR')).toBeTruthy();
    expect(screen.getByText('DÉBOGAGE')).toBeTruthy();
    expect(screen.getByText('09:00')).toBeTruthy();
    cleanup();
    render(<CardView card={{ ...base, content: { type: 'log', lines: [] } }} />);
    expect(screen.getByText("Aucune ligne pour l'instant.")).toBeTruthy();
  });

  it('keeps the rows of lines that stay when a full log drops its oldest line', () => {
    const lines = [{ text: 'a' }, { text: 'b' }, { text: 'b' }, { text: 'c', level: 'warn' as const }];
    const { rerender } = render(<CardView card={{ ...base, content: { type: 'log', lines } }} />);
    const before = [...rowOf('b'), ...rowOf('c')];
    rerender(<CardView card={{ ...base, updatedAt: '2026-12-10T08:00:01Z', content: { type: 'log', lines: [...lines.slice(1), { text: 'd' }] } }} />);
    expect([...rowOf('b'), ...rowOf('c')]).toEqual(before);
    expect(screen.queryByText('a')).toBeNull();
    expect(screen.getByText('ATTENTION')).toBeTruthy();
  });

  it('keeps a following log at the bottom unless the user scrolled up', () => {
    const { rerender } = render(<CardView card={logCard(3, '2026-12-10T08:00:00Z')} />);
    const log = screen.getByRole('log');
    // happy-dom has no layout: fake the box so "at the bottom" can be computed.
    Object.defineProperty(log, 'scrollHeight', { configurable: true, get: () => 1000 });
    Object.defineProperty(log, 'clientHeight', { configurable: true, get: () => 200 });
    rerender(<CardView card={logCard(4, '2026-12-10T08:00:01Z')} />);
    expect(log.scrollTop).toBe(1000);
    log.scrollTop = 100;
    log.dispatchEvent(new Event('scroll'));
    rerender(<CardView card={logCard(5, '2026-12-10T08:00:02Z')} />);
    expect(log.scrollTop).toBe(100);
    log.scrollTop = 800;
    log.dispatchEvent(new Event('scroll'));
    rerender(<CardView card={logCard(6, '2026-12-10T08:00:03Z')} />);
    expect(log.scrollTop).toBe(1000);
  });

  it('renders a read-only kanban with one count per column', () => {
    render(
      <CardView
        card={{
          ...base,
          title: 'Sprint',
          content: {
            type: 'kanban',
            columns: [{ id: 'todo', label: 'À faire' }, { id: 'doing', label: 'En cours', status: 'info' }, { id: 'done', label: 'Fait' }],
            items: [
              { label: 'Relire la PR', column: 'doing', meta: 'Alice', status: 'warning', href: '/pr/1' },
              { label: 'Notes de version', column: 'todo', description: 'vendredi' },
              { label: 'Node 26', column: 'todo' },
            ],
          },
        }}
      />,
    );
    expect(screen.getByRole('group', { name: 'À faire (2)' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'En cours (1)' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Fait (0)' })).toBeTruthy();
    expect(screen.getByText('Vide')).toBeTruthy();
    expect(screen.getByText('Attention')).toBeTruthy();
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Sprint' })).toBeTruthy();
  });

  it('draws a figure as a labelled SVG image', async () => {
    const { container } = render(
      <CardView
        card={{
          ...base,
          title: 'Cercle',
          content: {
            type: 'figure',
            view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2, grid: true, axes: true, equalAspect: true },
            shapes: [
              { kind: 'circle', center: [0, 0], r: 1, label: 'C' },
              { kind: 'point', x: 1, y: 0, label: 'A' },
              { kind: 'text', x: 0, y: 1.5, text: 'x² + y² = 1' },
            ],
          },
        }}
      />,
    );
    const svg = await screen.findByRole('img', { name: /^Cercle : Figure de 3 éléments/ });
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(screen.getByText('x² + y² = 1')).toBeTruthy();
    expect(container.querySelector('ellipse')).toBeTruthy();
  });

  it('marks a card stale once staleAfter has passed, keeping an error tone', () => {
    vi.useFakeTimers({ now: new Date('2026-12-10T08:00:30Z') });
    const card: CardT = { ...base, staleAfter: 60, source: 'cron', content: { type: 'kpi', value: 1 } };
    render(<CardView card={card} />);
    act(() => vi.advanceTimersByTime(0));
    expect(screen.queryByText(/Périmé/)).toBeNull();
    act(() => vi.advanceTimersByTime(31_000));
    expect(screen.getByText('Périmé depuis 0 s · cron')).toBeTruthy();
    expect(screen.getByLabelText('À surveiller')).toBeTruthy();
    act(() => vi.advanceTimersByTime(120_000));
    expect(screen.getByText('Périmé depuis 2 min · cron')).toBeTruthy();
    cleanup();
    render(<CardView card={{ ...card, tone: 'error' }} />);
    act(() => vi.advanceTimersByTime(0));
    expect(screen.getByText(/Périmé depuis/)).toBeTruthy();
    expect(screen.getByLabelText('Problème')).toBeTruthy();
  });

  it('highlights a card for a few seconds when its updatedAt changes, not on first render', () => {
    vi.useFakeTimers();
    const card: CardT = { ...base, content: { type: 'kpi', value: 1 } };
    const { rerender } = render(<CardView card={card} />);
    expect(screen.queryByLabelText('Mis à jour')).toBeNull();
    rerender(<CardView card={{ ...card, updatedAt: '2026-12-10T08:01:00Z', content: { type: 'kpi', value: 2 } }} />);
    expect(screen.getByLabelText('Mis à jour')).toBeTruthy();
    act(() => vi.advanceTimersByTime(HIGHLIGHT_MS + 10));
    expect(screen.queryByLabelText('Mis à jour')).toBeNull();
  });

  it('does not highlight a refresh that only confirms a staleAfter card', () => {
    // The store keeps updatedAt for an unchanged resend, except on staleAfter cards, which it re-stamps as fresh.
    const card: CardT = { ...base, staleAfter: 600, content: { type: 'kpi', value: 1 } };
    const { rerender } = render(<CardView card={card} />);
    rerender(<CardView card={{ ...card, updatedAt: '2026-12-10T08:01:00Z', content: { type: 'kpi', value: 1 } }} />);
    expect(screen.queryByLabelText('Mis à jour')).toBeNull();
    rerender(<CardView card={{ ...card, updatedAt: '2026-12-10T08:02:00Z', tone: 'warning', content: { type: 'kpi', value: 1 } }} />);
    expect(screen.getByLabelText('Mis à jour')).toBeTruthy();
  });
});
