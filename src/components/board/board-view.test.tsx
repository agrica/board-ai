// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardT, CardT } from '@/lib/board/schema';
import { FakeEventSource } from '@/test/fake-event-source';
import type { BoardPatch } from '@/lib/board/diff';
import { BoardView, scaledSpan } from './board-view';
import { MAX_RETRIES, RETRY_BASE_MS, RETRY_MAX_MS, retryDelay } from './use-board-stream';

const router = vi.hoisted(() => ({ replace: vi.fn<(href: string) => void>() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const at = '2026-12-10T08:00:00Z';
const later = '2026-12-10T09:00:00Z';
const board: BoardT = {
  id: 'main',
  title: 'Projet',
  subtitle: 'Vue du jour',
  columns: 12,
  sections: [
    { id: 'health', title: 'Santé', description: 'Checks locaux' },
    { id: 'later', title: 'Plus tard' },
  ],
  cards: [
    { id: 'alert', title: 'Annonce', updatedAt: at, content: { type: 'alert', status: 'info', message: 'Bienvenue' } },
    { id: 'tests', title: 'Tests', section: 'health', span: 3, updatedAt: at, content: { type: 'kpi', value: 12 } },
  ],
  createdAt: at,
  updatedAt: at,
  version: 3,
};

const kpi = (id: string, title: string, extra: Partial<CardT> = {}): CardT => ({ id, title, updatedAt: later, content: { type: 'kpi', value: 1 }, ...extra });
const patch = (extra: Partial<BoardPatch>): BoardPatch => ({ fromVersion: 3, version: 4, updatedAt: later, ...extra });

const searchbox = () => screen.getByRole('searchbox', { name: 'Rechercher dans les cartes' }) as HTMLInputElement;

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  FakeEventSource.install();
  router.replace.mockReset();
  window.history.replaceState(null, '', '/b/main');
  setVisibility('visible');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('BoardView', () => {
  it('renders the board: loose cards first, then sections in order', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Projet' })).toBeTruthy();
    expect(screen.getByText('Vue du jour')).toBeTruthy();
    expect(screen.getByText('Bienvenue')).toBeTruthy();
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual(['Santé', 'Plus tard']);
    expect(screen.getByText('Checks locaux')).toBeTruthy();
    expect(screen.getByText("Aucune carte pour l'instant.")).toBeTruthy();
  });

  it('explains how to fill a missing board', () => {
    render(<BoardView id="ghost" initial={null} initialFailure={null} />);
    expect(screen.getByRole('heading', { level: 1, name: 'ghost' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: "Le board « ghost » n'existe pas encore" })).toBeTruthy();
    expect(screen.getByText(/^Demandez par exemple à Claude/)).toBeTruthy();
    expect(screen.getByText(/board_apply/)).toBeTruthy();
  });

  it('shows a read failure without claiming the board does not exist', async () => {
    render(<BoardView id="ghost" initial={null} initialFailure={null} />);
    await act(async () => FakeEventSource.last().emit('failure', { message: 'ghost.json is not a valid board' }));
    expect(screen.getByText('ghost.json is not a valid board')).toBeTruthy();
    expect(screen.getByText(/Corrigez le fichier JSON/)).toBeTruthy();
    // Not queryByText: Astryx's polite live region still holds the empty state announced before the failure arrived.
    expect(screen.queryByRole('heading', { name: /n'existe pas encore/ })).toBeNull();
    expect(screen.queryByText(/^Demandez par exemple/)).toBeNull();
  });

  it('keeps showing the last good board under a failure', () => {
    render(<BoardView id="main" initial={board} initialFailure="main.json is not a valid board" />);
    expect(screen.getByText('main.json is not a valid board')).toBeTruthy();
    expect(screen.getByText('Bienvenue')).toBeTruthy();
  });

  it('scales card spans to the columns shown', () => {
    expect(scaledSpan(4, 12, 12)).toBe(4);
    expect(scaledSpan(4, 12, 6)).toBe(2);
    expect(scaledSpan(3, 12, 6)).toBe(2);
    expect(scaledSpan(1, 12, 6)).toBe(1);
    expect(scaledSpan(12, 12, 6)).toBe(6);
    expect(scaledSpan(8, 12, 1)).toBe(1);
  });
});

describe('live updates', () => {
  it('subscribes to its stream and applies snapshots', async () => {
    const { unmount } = render(<BoardView id="main" initial={board} initialFailure={null} />);
    const source = FakeEventSource.last();
    expect(source.url).toBe('/api/boards/main/stream');
    expect(screen.getByText('Connexion…')).toBeTruthy();

    await act(async () => source.open());
    expect(screen.getByText('En direct')).toBeTruthy();

    await act(async () => source.emit('board', { ...board, title: 'Projet renommé', cards: [] }));
    expect(screen.getAllByText('Projet renommé').length).toBeGreaterThan(0);
    expect(document.title).toBe('Projet renommé · Board AI');

    // A network error: the browser retries by itself.
    source.readyState = FakeEventSource.CONNECTING;
    await act(async () => source.emit('error'));
    expect(screen.getByText('Hors ligne, reconnexion…')).toBeTruthy();

    unmount();
    expect(source.closed).toBe(true);
  });

  it('applies patches in place, then more patches on top', async () => {
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    const source = FakeEventSource.last();
    await act(async () => {
      source.emit('patch', patch({ upsert: [kpi('alert', 'Annonce mise à jour'), kpi('new', 'Nouvelle')], settings: { title: 'Ops', columns: 12, sections: board.sections } }));
      source.emit('patch', patch({ fromVersion: 4, version: 5, remove: ['tests'] }));
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Ops' })).toBeTruthy();
    expect(screen.queryByText('Vue du jour')).toBeNull();
    expect(screen.getByText('Annonce mise à jour')).toBeTruthy();
    expect(screen.getByText('Nouvelle')).toBeTruthy();
    expect(screen.queryByText('Tests')).toBeNull();
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it('reopens the stream for a fresh snapshot when a patch does not follow the board shown', async () => {
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    const first = FakeEventSource.last();
    await act(async () => first.emit('patch', patch({ fromVersion: 7, version: 8, upsert: [kpi('x', 'Fantôme')] })));
    expect(screen.queryByText('Fantôme')).toBeNull();
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.openCount()).toBe(1);

    const second = FakeEventSource.last();
    await act(async () => second.emit('board', { ...board, version: 8, cards: [kpi('x', 'Synchronisée')] }));
    expect(screen.getByText('Synchronisée')).toBeTruthy();
  });

  it('resyncs when a patch arrives for a board it does not have', async () => {
    render(<BoardView id="ghost" initial={null} initialFailure="ghost.json is not a valid board" />);
    await act(async () => FakeEventSource.last().emit('patch', patch({})));
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('clears a failure once a patch applies', async () => {
    render(<BoardView id="main" initial={board} initialFailure="main.json is not a valid board" />);
    await act(async () => FakeEventSource.last().emit('patch', patch({})));
    expect(screen.queryByText('main.json is not a valid board')).toBeNull();
  });

  it('reopens a closed stream with a capped exponential backoff, then gives up', async () => {
    vi.useFakeTimers();
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    for (let failure = 1; failure <= MAX_RETRIES; failure++) {
      const source = FakeEventSource.last();
      await act(async () => source.fail());
      expect(screen.getByText('Hors ligne, reconnexion…')).toBeTruthy();
      await act(async () => vi.advanceTimersByTime(retryDelay(failure) - 1));
      expect(FakeEventSource.instances).toHaveLength(failure);
      await act(async () => vi.advanceTimersByTime(1));
      expect(FakeEventSource.instances).toHaveLength(failure + 1);
    }
    await act(async () => FakeEventSource.last().fail());
    expect(screen.getByText('Déconnecté, rechargez la page')).toBeTruthy();
    await act(async () => vi.advanceTimersByTime(RETRY_MAX_MS * 2));
    expect(FakeEventSource.instances).toHaveLength(MAX_RETRIES + 1);
  });

  it('starts the backoff over once a reopened stream connects', async () => {
    vi.useFakeTimers();
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    await act(async () => FakeEventSource.last().fail());
    await act(async () => vi.advanceTimersByTime(retryDelay(1)));
    await act(async () => FakeEventSource.last().fail());
    await act(async () => vi.advanceTimersByTime(retryDelay(2)));
    expect(FakeEventSource.instances).toHaveLength(3);
    await act(async () => FakeEventSource.last().open());
    expect(screen.getByText('En direct')).toBeTruthy();
    await act(async () => FakeEventSource.last().fail());
    await act(async () => vi.advanceTimersByTime(RETRY_BASE_MS));
    expect(FakeEventSource.instances).toHaveLength(4);
  });

  it('never gives up on a wall screen, retrying at the capped delay', async () => {
    vi.useFakeTimers();
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ wall: '1' }} />);
    for (let failure = 1; failure <= MAX_RETRIES + 3; failure++) {
      await act(async () => FakeEventSource.last().fail());
      await act(async () => vi.advanceTimersByTime(retryDelay(failure)));
    }
    expect(FakeEventSource.instances).toHaveLength(MAX_RETRIES + 4);
    expect(screen.getByText('Hors ligne, reconnexion…')).toBeTruthy();
    expect(screen.queryByText('Déconnecté, rechargez la page')).toBeNull();
  });

  it('retries a given-up stream at once when the browser comes back online', async () => {
    vi.useFakeTimers();
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    for (let failure = 1; failure <= MAX_RETRIES; failure++) {
      await act(async () => FakeEventSource.last().fail());
      await act(async () => vi.advanceTimersByTime(retryDelay(failure)));
    }
    await act(async () => FakeEventSource.last().fail());
    expect(screen.getByText('Déconnecté, rechargez la page')).toBeTruthy();

    await act(async () => window.dispatchEvent(new Event('online')));
    expect(FakeEventSource.instances).toHaveLength(MAX_RETRIES + 2);
    expect(screen.getByText('Connexion…')).toBeTruthy();
    // The backoff starts over: the next failure waits the base delay again.
    await act(async () => FakeEventSource.last().fail());
    await act(async () => vi.advanceTimersByTime(RETRY_BASE_MS));
    expect(FakeEventSource.instances).toHaveLength(MAX_RETRIES + 3);
  });

  it('retries a dead stream when the tab becomes visible, and leaves a working one alone', async () => {
    vi.useFakeTimers();
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    await act(async () => FakeEventSource.last().open());
    await act(async () => setVisibility('hidden'));
    await act(async () => setVisibility('visible'));
    expect(FakeEventSource.instances).toHaveLength(1);

    await act(async () => FakeEventSource.last().fail());
    await act(async () => setVisibility('hidden'));
    expect(FakeEventSource.instances).toHaveLength(1);
    await act(async () => setVisibility('visible'));
    expect(FakeEventSource.instances).toHaveLength(2);
    // The pending backoff timer was dropped: no second stream opens when it would have fired.
    await act(async () => vi.advanceTimersByTime(RETRY_MAX_MS));
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('computes retry delays', () => {
    expect([1, 2, 3, 6, 20].map(retryDelay)).toEqual([1_000, 2_000, 4_000, 30_000, 30_000]);
    expect(retryDelay(0)).toBe(RETRY_BASE_MS);
  });
});

describe('filters', () => {
  const mixed: BoardT = {
    ...board,
    cards: [
      kpi('cpu', 'CPU', { tone: 'error', section: 'health' }),
      kpi('disk', 'Disque', { source: 'df -h' }),
      kpi('mem', 'Mémoire', { section: 'health', content: { type: 'kpi', value: 3, status: 'warning' } }),
      kpi('net', 'Réseau', { section: 'later' }),
    ],
  };

  it('shows only problems, hides emptied sections and counts hidden cards', async () => {
    render(<BoardView id="main" initial={mixed} initialFailure={null} />);
    expect(document.title).toBe('(2) Projet · Board AI');
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: 'Problèmes (2)' })));
    expect(screen.getByText('CPU')).toBeTruthy();
    expect(screen.getByText('Mémoire')).toBeTruthy();
    expect(screen.queryByText('Disque')).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: 'Plus tard' })).toBeNull();
    expect(screen.getByText('2 cartes masquées')).toBeTruthy();
    expect(window.location.search).toBe('?only=issues');

    await act(async () => fireEvent.click(screen.getByRole('radio', { name: 'Tous' })));
    expect(screen.getByText('Disque')).toBeTruthy();
    expect(screen.queryByText(/masquée/)).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('searches titles and sources, keeping the query in the URL', async () => {
    window.history.replaceState(null, '', '/b/main?wall=0');
    render(<BoardView id="main" initial={mixed} initialFailure={null} />);
    await act(async () => fireEvent.change(searchbox(), { target: { value: 'DF' } }));
    expect(screen.getByText('Disque')).toBeTruthy();
    expect(screen.getByText('3 cartes masquées')).toBeTruthy();
    expect(window.location.search).toBe('?wall=0&q=DF');

    await act(async () => fireEvent.change(searchbox(), { target: { value: 'memoire' } }));
    expect(screen.getByText('Mémoire')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Santé' })).toBeTruthy();

    await act(async () => fireEvent.change(searchbox(), { target: { value: 'introuvable' } }));
    expect(screen.getByText('Aucune carte ne correspond au filtre.')).toBeTruthy();
  });

  it('starts from the URL and says one card in the singular', () => {
    render(<BoardView id="main" initial={mixed} initialFailure={null} params={{ only: 'issues', q: 'cpu' }} />);
    expect(searchbox().value).toBe('cpu');
    expect(screen.getByText('CPU')).toBeTruthy();
    expect(screen.getByText('3 cartes masquées')).toBeTruthy();
    cleanup();
    render(<BoardView id="main" initial={mixed} initialFailure={null} params={{ q: 'e' }} />);
    expect(screen.getByText('1 carte masquée')).toBeTruthy();
  });

  it('focuses the search with "/"', async () => {
    render(<BoardView id="main" initial={mixed} initialFailure={null} />);
    await act(async () => fireEvent.keyDown(window, { key: '/' }));
    expect(document.activeElement).toBe(searchbox());
  });

  it('has no filter bar on an empty board', () => {
    render(<BoardView id="main" initial={{ ...board, cards: [] }} initialFailure={null} />);
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });
});

describe('stale cards', () => {
  it('counts a card past its staleAfter as a problem, in the tab title and the filter', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-10T09:00:30Z') });
    const watched: BoardT = { ...board, cards: [kpi('feed', 'Flux', { staleAfter: 60 }), kpi('calm', 'Calme')] };
    render(<BoardView id="main" initial={watched} initialFailure={null} params={{ only: 'issues' }} />);
    expect(document.title).toBe('Projet · Board AI');
    expect(screen.queryByText('Flux')).toBeNull();

    await act(async () => vi.advanceTimersByTime(30_100));
    expect(document.title).toBe('(1) Projet · Board AI');
    expect(screen.getByText('Flux')).toBeTruthy();
    expect(screen.queryByText('Calme')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Problèmes (1)' })).toBeTruthy();
  });
});

describe('tab title', () => {
  it('does not mark a resent snapshot of the same version as a change', async () => {
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    const source = FakeEventSource.last();
    await act(async () => setVisibility('hidden'));
    await act(async () => source.emit('board', { ...board }));
    expect(document.title).toBe('Projet · Board AI');
    await act(async () => source.emit('board', { ...board, version: 4 }));
    expect(document.title).toBe('• Projet · Board AI');
  });

  it('marks changes received while hidden until the tab is seen again', async () => {
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    const source = FakeEventSource.last();
    expect(document.title).toBe('Projet · Board AI');

    await act(async () => source.emit('patch', patch({})));
    expect(document.title).toBe('Projet · Board AI');

    await act(async () => setVisibility('hidden'));
    await act(async () => source.emit('patch', patch({ fromVersion: 4, version: 5, upsert: [kpi('cpu', 'CPU', { tone: 'warning' })] })));
    expect(document.title).toBe('• (1) Projet · Board AI');

    await act(async () => setVisibility('visible'));
    expect(document.title).toBe('(1) Projet · Board AI');
  });
});

describe('desktop mode', () => {
  const sectioned: BoardT = { ...board, cards: [...board.cards, kpi('later-kpi', 'Plus tard KPI', { section: 'later' })] };

  it('shows a compact read-only header: no navigation, filters, fullscreen or notifications', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1' }} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Projet' })).toBeTruthy();
    expect(screen.queryByText('Board AI')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Plein écran' })).toBeNull();
    expect(screen.queryByRole('button', { name: /notif/i })).toBeNull();
    expect(document.documentElement.hasAttribute('data-desktop')).toBe(true);
    // The user's desktop pointer is never hidden.
    expect(document.documentElement.hasAttribute('data-idle-cursor')).toBe(false);
  });

  it('takes no screen wake lock', () => {
    const request = vi.fn<() => Promise<{ release: () => Promise<void> }>>(async () => ({ release: async () => {} }));
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
    try {
      render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1' }} />);
      expect(request).not.toHaveBeenCalled();
    } finally {
      delete (navigator as { wakeLock?: unknown }).wakeLock;
    }
  });

  it('removes its marker when it unmounts', () => {
    const { unmount } = render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1' }} />);
    unmount();
    expect(document.documentElement.hasAttribute('data-desktop')).toBe(false);
  });

  it('shows one section per screen, or the listed cards', () => {
    render(<BoardView id="main" initial={sectioned} initialFailure={null} params={{ desktop: '1', section: 'later' }} />);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Plus tard']);
    expect(screen.queryByText('Bienvenue')).toBeNull();
    cleanup();
    render(<BoardView id="main" initial={sectioned} initialFailure={null} params={{ desktop: '1', cards: 'alert' }} />);
    expect(screen.getByText('Bienvenue')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
  });

  it('gives way to wall mode when both are asked for', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1', wall: '1' }} />);
    expect(screen.getByRole('button', { name: 'Plein écran' })).toBeTruthy();
    expect(document.documentElement.hasAttribute('data-desktop')).toBe(false);
  });

  it('closes its stream while hidden and reopens it, with a fresh snapshot, once visible', async () => {
    vi.useFakeTimers();
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1' }} />);
    await act(async () => FakeEventSource.last().open());
    await act(async () => setVisibility('hidden'));
    expect(FakeEventSource.openCount()).toBe(0);
    // Hidden for a long time: nothing reconnects behind the user's fullscreen app, and no offline banner is due.
    await act(async () => vi.advanceTimersByTime(RETRY_MAX_MS * 4));
    expect(FakeEventSource.instances).toHaveLength(1);

    await act(async () => setVisibility('visible'));
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.openCount()).toBe(1);
    expect(screen.getByText('Connexion…')).toBeTruthy();
    expect(screen.queryByText(/Hors ligne depuis/)).toBeNull();
    await act(async () => {
      FakeEventSource.last().open();
      FakeEventSource.last().emit('board', { ...board, title: 'Projet à jour', version: 9 });
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Projet à jour' })).toBeTruthy();
    expect(screen.getByText('En direct')).toBeTruthy();
  });

  it('drops a pending retry while hidden', async () => {
    vi.useFakeTimers();
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1' }} />);
    await act(async () => FakeEventSource.last().fail());
    await act(async () => setVisibility('hidden'));
    await act(async () => vi.advanceTimersByTime(RETRY_MAX_MS));
    expect(FakeEventSource.instances).toHaveLength(1);
    await act(async () => setVisibility('visible'));
    expect(FakeEventSource.instances).toHaveLength(2);
  });

  it('keeps a hidden stream open outside desktop mode', async () => {
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    await act(async () => FakeEventSource.last().open());
    await act(async () => setVisibility('hidden'));
    expect(FakeEventSource.openCount()).toBe(1);
  });
});

describe('wall mode', () => {
  it('shows a compact header without navigation or subtitle', async () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ wall: '1' }} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Projet' })).toBeTruthy();
    expect(screen.queryByText('Vue du jour')).toBeNull();
    expect(screen.queryByText('Board AI')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByText('Connexion…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Plein écran' })).toBeTruthy();
  });

  it('toggles fullscreen with the button and the F key', async () => {
    let element: Element | null = null;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => element });
    document.documentElement.requestFullscreen = vi.fn<() => Promise<void>>(async () => {
      element = document.documentElement;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    document.exitFullscreen = vi.fn<() => Promise<void>>(async () => {
      element = null;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ wall: '1' }} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Plein écran' })));
    expect(screen.getByRole('button', { name: 'Quitter le plein écran' })).toBeTruthy();
    await act(async () => fireEvent.keyDown(window, { key: 'f' }));
    expect(document.exitFullscreen).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Plein écran' })).toBeTruthy();
  });

  it('applies URL filters and says how many cards they hide', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ wall: '1', only: 'issues' }} />);
    expect(screen.getByText('2 cartes masquées')).toBeTruthy();
  });

  it('rotates through the cycle, keeping wall mode', async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, '', '/b/main?wall=1&cycle=main,ops&every=15');
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ wall: '1', cycle: 'main,ops', every: '15' }} />);
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(router.replace).toHaveBeenCalledWith('/b/ops?wall=1&cycle=main%2Cops&every=15');
  });

  it('does not rotate outside wall mode', async () => {
    vi.useFakeTimers();
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ cycle: 'main,ops', every: '15' }} />);
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(router.replace).not.toHaveBeenCalled();
  });
});
