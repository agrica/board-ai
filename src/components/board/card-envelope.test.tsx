// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import { ackTime } from './ack';
import { CardView } from './card-view';
import { lineKeys, logItem } from '@/lib/board/acks';

vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: (await import('@/test/sized-recharts')).SizedContainer,
}));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

// The heavy bodies load on demand; importing them up front keeps each test's wait short even on a cold run.
beforeAll(async () => {
  await import('./chart');
});


const at = '2026-12-10T08:00:00Z';
const base = { id: 'disk', title: 'Disque', updatedAt: at } as const;
const kpi = (extra: Partial<CardT> = {}): CardT => ({ ...base, content: { type: 'kpi', value: 1 }, ...extra });

describe('anchor and drill-down', () => {
  it('carries its #card- anchor with room above it, unless the board anchors the cell', () => {
    const { container } = render(<CardView card={kpi()} />);
    const card = container.querySelector<HTMLElement>('#card-disk');
    expect(card).toBeTruthy();
    expect(card!.style.scrollMarginTop).toBe('var(--spacing-8)');
    cleanup();
    const cell = render(<CardView card={kpi()} hasAnchor={false} />);
    expect(cell.container.querySelector('#card-disk')).toBeNull();
  });

  it('stands out while the URL targets it', () => {
    window.history.replaceState(null, '', '/b/main#card-disk');
    const { container } = render(<CardView card={kpi()} />);
    expect(container.querySelector('[data-target]')).toBeTruthy();
    window.history.replaceState(null, '', '/b/main#card-other');
    act(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
    expect(container.querySelector('[data-target]')).toBeNull();
  });

  it('links to its detail board with a way back, and names its owner next to the source', () => {
    render(<CardView card={kpi({ detail: { board: 'ops', card: 'disk-c' }, owner: 'agent-ci', source: 'df -h' })} board="main" />);
    expect(screen.getByRole('link', { name: 'Détails →' }).getAttribute('href')).toBe('/b/ops?from=main#card-disk-c');
    expect(screen.getByText('df -h · Responsable : agent-ci')).toBeTruthy();
  });

  it('turns card: and board: links into page links', () => {
    render(
      <CardView
        card={{
          ...base,
          content: { type: 'list', items: [{ label: 'Voir le build', href: 'card:build' }, { label: 'Ops', href: 'board:ops#disk' }] },
        }}
      />,
    );
    expect(screen.getByRole('link', { name: /Voir le build/ }).getAttribute('href')).toBe('#card-build');
    expect(screen.getByRole('link', { name: /Ops/ }).getAttribute('href')).toBe('/b/ops#card-disk');
    cleanup();
    render(<CardView card={{ ...base, content: { type: 'kanban', columns: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], items: [{ label: 'Tâche', column: 'a', href: 'card:x' }] } }} />);
    expect(screen.getByRole('link', { name: /Tâche/ }).getAttribute('href')).toBe('#card-x');
  });
});

describe('acknowledgements', () => {
  const ackAt = '2026-12-10T08:05:00Z';

  it('acknowledges an alert as a whole', () => {
    const onAck = vi.fn<(item?: string) => void>();
    const card: CardT = { ...base, content: { type: 'alert', status: 'error', message: 'Disque plein' } };
    const { rerender } = render(<CardView card={card} onAck={onAck} />);
    fireEvent.click(screen.getByRole('button', { name: 'Acquitter : Disque plein' }));
    expect(onAck).toHaveBeenCalledWith();
    rerender(<CardView card={card} onAck={onAck} acks={[{ card: 'disk', kind: 'ack', at: ackAt }]} />);
    expect(screen.getByText(`Acquittée à ${ackTime(ackAt)}`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Acquitter/ })).toBeNull();
  });

  it('acknowledges failing status items one by one, never OK ones', () => {
    const onAck = vi.fn<(item?: string) => void>();
    const card: CardT = { ...base, content: { type: 'status', items: [{ label: 'API', status: 'error' }, { label: 'DB', status: 'warning' }, { label: 'Cache', status: 'ok' }] } };
    render(<CardView card={card} onAck={onAck} acks={[{ card: 'disk', item: 'DB', kind: 'ack', at: ackAt }, { card: 'other', item: 'API', kind: 'ack', at: ackAt }]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Acquitter : API' }));
    expect(onAck).toHaveBeenCalledWith('API');
    expect(screen.getByText(`Acquittée à ${ackTime(ackAt)}`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Acquitter : Cache' })).toBeNull();
  });

  it('acknowledges error log lines by a stable key', () => {
    const onAck = vi.fn<(item?: string) => void>();
    const lines = [{ text: 'ok' }, { text: 'boom', level: 'error' as const }];
    render(<CardView card={{ ...base, content: { type: 'log', lines } }} onAck={onAck} />);
    expect(screen.getAllByRole('button', { name: /Acquitter/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Acquitter : boom' }));
    expect(onAck).toHaveBeenCalledWith(logItem(lineKeys(lines)[1]!));
  });

  it('shows acknowledgements but no buttons on a wall', () => {
    render(<CardView card={{ ...base, content: { type: 'alert', status: 'warning', message: 'Chaud' } }} onAck={vi.fn<(item?: string) => void>()} isWall />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('long tables and logs', () => {
  it('shows the first 200 rows of a table until asked for all', () => {
    const rows = Array.from({ length: 250 }, (_, i) => ({ n: `ligne ${i}` }));
    render(<CardView card={{ ...base, content: { type: 'table', columns: [{ key: 'n', header: 'N' }], rows } }} />);
    // A ranking puts its most important rows first: those are the ones kept.
    expect(screen.getByText('ligne 0')).toBeTruthy();
    expect(screen.getByText('ligne 199')).toBeTruthy();
    expect(screen.queryByText('ligne 200')).toBeNull();
    expect(screen.getByText('50 lignes de plus masquées')).toBeTruthy();
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Tout afficher' })));
    expect(screen.getByText('ligne 249')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Tout afficher' })).toBeNull();
  });

  it('shows the newest 200 lines of a log', () => {
    const lines = Array.from({ length: 201 }, (_, i) => ({ text: `l${i}` }));
    render(<CardView card={{ ...base, content: { type: 'log', lines } }} />);
    expect(screen.queryByText('l0')).toBeNull();
    expect(screen.getByText('1 ligne plus ancienne masquée')).toBeTruthy();
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Tout afficher' })));
    expect(screen.getByText('l0')).toBeTruthy();
  });

  it('keeps the reveal button out of a following log region and quiets the region while revealing', () => {
    const lines = Array.from({ length: 201 }, (_, i) => ({ text: `l${i}` }));
    const card: CardT = { ...base, content: { type: 'log', follow: true, lines } };
    const { rerender } = render(<CardView card={card} />);
    const log = screen.getByRole('log');
    const button = screen.getByRole('button', { name: 'Tout afficher' });
    expect(log.contains(button)).toBe(false);
    expect(log.getAttribute('aria-live')).toBe('polite');
    act(() => fireEvent.click(button));
    expect(screen.getByRole('log').getAttribute('aria-live')).toBe('off');
    // The next push speaks again.
    rerender(<CardView card={{ ...card, updatedAt: '2030-01-01T00:00:00.000Z', content: { type: 'log', follow: true, lines: [...lines, { text: 'nouvelle' }] } }} />);
    expect(screen.getByRole('log').getAttribute('aria-live')).toBe('polite');
  });
});

describe('heavy bodies', () => {
  const chart: CardT = { ...base, title: 'Latence', content: { type: 'chart', kind: 'line', x: 'd', unit: 'ms', series: [{ key: 'v', label: 'p95' }], data: [{ d: 'lun', v: 10 }, { d: 'mar', v: 30 }] } };

  it('draws the series toggles and the thinning note outside the deferred plot', () => {
    const data = Array.from({ length: 1000 }, (_, i) => ({ d: i, v: i, w: -i }));
    render(<CardView card={{ ...chart, content: { type: 'chart', kind: 'line', x: 'd', series: [{ key: 'v', label: 'p95' }, { key: 'w', label: 'p50' }], data } }} />);
    // Present before recharts loads: the placeholder then only stands for the plot, whose height it knows.
    expect(screen.getByRole('group', { name: 'Séries affichées' })).toBeTruthy();
    expect(screen.getByText(/^Affichage simplifié de 1\s000 points/)).toBeTruthy();
  });

  it('summarizes a chart for screen readers before and after it loads', async () => {
    const { container } = render(<CardView card={chart} />);
    expect(screen.getByText(/p95 : min 10 ms, max 30 ms, dernière valeur 30 ms/)).toBeTruthy();
    await waitFor(() => expect(container.querySelector('.recharts-line-curve')).toBeTruthy(), { timeout: 5000 });
  });

  it('waits until an offscreen chart nears the screen', async () => {
    let notify: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
    const disconnect = vi.fn<() => void>();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          notify = callback;
        }
        observe() {}
        disconnect = disconnect;
      },
    );
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5000, bottom: 5300 } as DOMRect);
    const { container } = render(<CardView card={chart} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.querySelector('.recharts-wrapper')).toBeNull();
    rect.mockRestore();
    act(() => notify!([{ isIntersecting: true }]));
    await waitFor(() => expect(container.querySelector('.recharts-line-curve')).toBeTruthy(), { timeout: 5000 });
    expect(disconnect).toHaveBeenCalled();
  });

  it('draws everything before printing', async () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5000, bottom: 5300 } as DOMRect);
    const { container } = render(<CardView card={chart} />);
    rect.mockRestore();
    act(() => window.dispatchEvent(new Event('beforeprint')));
    await waitFor(() => expect(container.querySelector('.recharts-line-curve')).toBeTruthy(), { timeout: 5000 });
  });

  it('renders markdown without a dollar sign without math, and new card types inside the envelope', async () => {
    const { container } = render(<CardView card={{ ...base, content: { type: 'markdown', markdown: 'Pas de formule ici.' } }} />);
    expect(screen.getByText('Pas de formule ici.')).toBeTruthy();
    expect(container.querySelector('math')).toBeNull();
    cleanup();
    render(<CardView card={{ ...base, content: { type: 'quiz', questions: [{ id: 'q', prompt: 'Combien ?', answer: '42' }] } }} />);
    expect(screen.getByText('Combien ?', { exact: false })).toBeTruthy();
    cleanup();
    render(<CardView card={{ ...base, title: 'Arbre', content: { type: 'tree', nodes: [{ id: 'a', label: 'racine' }] } }} />);
    expect(within(screen.getByRole('tree', { name: 'Arbre' })).getByText('racine')).toBeTruthy();
    cleanup();
    render(<CardView card={{ ...base, content: { type: 'prompt', question: 'Go ?', fields: [{ id: 'ok', kind: 'checkbox', label: 'Oui' }] } }} board="main" />);
    expect(screen.getByRole('button', { name: 'Envoyer' })).toBeTruthy();
  });
});
