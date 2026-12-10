// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardT, CardT } from '@/lib/board/schema';
import { FakeEventSource } from '@/test/fake-event-source';
import { installFakeIndexedDB } from '@/test/fake-indexed-db';
import { BoardView, formatSince, OFFLINE_BANNER_MS, readCardList } from './board-view';
import { loadBoard, saveBoard } from './offline-cache';
import { WALL_TAB_MS } from './use-tabs';
import { readDesktopAlpha, readDesktopBackground } from './use-wall';

const router = vi.hoisted(() => ({ replace: vi.fn<(href: string) => void>() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const at = '2026-12-10T08:00:00Z';
const kpi = (id: string, title: string, extra: Record<string, unknown> = {}): CardT => ({ id, title, updatedAt: at, content: { type: 'kpi', value: 1 }, ...extra }) as CardT;

const board: BoardT = {
  id: 'main',
  title: 'Projet',
  columns: 12,
  sections: [
    { id: 'ci', title: 'Intégration' },
    { id: 'ops', title: 'Production' },
  ],
  cards: [
    kpi('intro', 'Accueil'),
    kpi('build', 'Build', { section: 'ci', group: 'pipeline' }),
    kpi('tests', 'Tests', { section: 'ci', group: 'pipeline', tone: 'error' }),
    kpi('lint', 'Lint', { section: 'ci', group: 'pipeline', tone: 'warning' }),
    kpi('deploy', 'Déploiement', { section: 'ops' }),
  ],
  createdAt: at,
  updatedAt: at,
  version: 3,
};

const panel = () => screen.getByRole('tabpanel');
// Elements scrolled into view; the tab strip may scroll its own selected tab too, so tests look among them.
const scrolled = () => vi.mocked(Element.prototype.scrollIntoView).mock.contexts as Element[];
// A tab's accessible name also carries its problem marker, hence the prefix match.
const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) });

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

beforeEach(() => {
  FakeEventSource.install();
  router.replace.mockReset();
  window.history.replaceState(null, '', '/b/main');
  setVisibility('visible');
  Element.prototype.scrollIntoView = vi.fn<() => void>();
  vi.stubGlobal('indexedDB', undefined);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('tabbed groups', () => {
  it('shows a group as one block of tabs, marking hidden tabs with a problem', async () => {
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Build')]));
    expect(within(panel()).getByText('Build')).toBeTruthy();
    expect(screen.getByLabelText('Erreur dans cet onglet')).toBeTruthy();
    expect(screen.getByLabelText('Avertissement dans cet onglet')).toBeTruthy();
    // Cards outside the group render as usual, each in a cell a #card- link can reach.
    expect(document.getElementById('card-deploy')).toBeTruthy();
    expect(document.querySelector('[data-cards="build tests lint"]')).toBeTruthy();

    await act(async () => fireEvent.click(tab('Tests')));
    expect(within(panel()).getByText('Tests')).toBeTruthy();
    expect(window.location.search).toBe('?tab.pipeline=tests');
    expect(screen.queryByLabelText('Erreur dans cet onglet')).toBeNull();
  });

  it('opens the tab named in the URL', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ tabs: { pipeline: 'lint' } }} />);
    expect(within(panel()).getByText('Lint')).toBeTruthy();
  });

  it('keeps only the tabs that match the filters', async () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ only: 'issues' }} />);
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(within(panel()).getByText('Tests')).toBeTruthy();
    await act(async () => fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lint' } }));
    // One tab left: a plain card, no strip.
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByText('Lint')).toBeTruthy();
  });

  it('rotates the tabs on a wall screen', async () => {
    vi.useFakeTimers();
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ wall: '1' }} />);
    expect(within(panel()).getByText('Build')).toBeTruthy();
    await act(async () => vi.advanceTimersByTime(WALL_TAB_MS));
    expect(within(panel()).getByText('Tests')).toBeTruthy();
  });
});

describe('navigation', () => {
  it('links back to the board it was opened from', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ from: 'portfolio' }} parentTitle="Portefeuille" />);
    const parent = screen.getByRole('link', { name: '← Portefeuille' });
    expect(parent.getAttribute('href')).toBe('/b/portfolio');
    // The link leads away from this page: it must not be announced as the current one.
    expect(parent.hasAttribute('aria-current')).toBe(false);
    cleanup();
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ from: 'portfolio' }} />);
    expect(screen.getByRole('link', { name: '← portfolio' })).toBeTruthy();
    cleanup();
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ from: 'main' }} />);
    expect(screen.queryByRole('navigation', { name: 'Board parent' })).toBeNull();
  });

  it('opens the tab of a linked card and scrolls to it', async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, '', '/b/main#card-lint');
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    await act(async () => vi.advanceTimersByTime(50));
    expect(within(panel()).getByText('Lint')).toBeTruthy();
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    // Either the tab block (data-cards) or the card's own element, should the card body carry the id itself.
    expect(scrolled().some((element) => element.getAttribute('data-cards') === 'build tests lint' || element.id === 'card-lint')).toBe(true);

    window.history.replaceState(null, '', '/b/main#card-deploy');
    await act(async () => window.dispatchEvent(new Event('hashchange')));
    await act(async () => vi.advanceTimersByTime(50));
    expect(scrolled().some((element) => element.id === 'card-deploy')).toBe(true);
  });
});

describe('presentation mode', () => {
  it('shows one section per slide with a counter, driven by the keyboard', async () => {
    window.history.replaceState(null, '', '/b/main?present=1');
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ present: '1' }} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Projet' })).toBeTruthy();
    expect(screen.getByText('1 / 3')).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Précédent' }).hasAttribute('disabled') || screen.getByRole('button', { name: 'Précédent' }).getAttribute('aria-disabled') === 'true').toBe(true);

    await act(async () => fireEvent.keyDown(window, { key: 'ArrowRight' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Intégration' })).toBeTruthy();
    expect(screen.getByText('2 / 3')).toBeTruthy();
    expect(window.location.search).toBe('?present=1&step=2');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Suivant' })));
    expect(screen.getByRole('heading', { level: 1, name: 'Production' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Quitter la présentation' }).getAttribute('href')).toBe('/b/main');
  });

  it('starts at &step= and follows the section Claude presents until the user takes over', async () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ present: '1', step: '3' }} />);
    expect(screen.getByText('3 / 3')).toBeTruthy();
    const source = FakeEventSource.last();
    await act(async () => source.emit('board', { ...board, version: 4, present: { section: 'ci', follow: true } }));
    expect(screen.getByRole('heading', { level: 1, name: 'Intégration' })).toBeTruthy();

    await act(async () => fireEvent.keyDown(window, { key: 'ArrowLeft' }));
    await act(async () => source.emit('board', { ...board, version: 5, present: { section: 'ops', follow: true } }));
    expect(screen.getByText('1 / 3')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Suivre Claude' })));
    expect(screen.getByRole('heading', { level: 1, name: 'Production' })).toBeTruthy();
  });

  it('says when there is nothing to present', () => {
    render(<BoardView id="main" initial={{ ...board, cards: [] }} initialFailure={null} params={{ present: '1' }} />);
    expect(screen.getByText('Rien à présenter')).toBeTruthy();
    expect(screen.getByText('0 / 0')).toBeTruthy();
  });

  it('is offered from the top bar', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    expect(screen.getByRole('link', { name: 'Présenter' }).getAttribute('href')).toBe('/b/main?present=1');
  });
});

describe('embed mode', () => {
  it('shows a compact single column with the chosen cards only', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ embed: '1', cards: 'deploy,intro,../x' }} />);
    expect(screen.queryByText('Board AI')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    // The iframe is its own document: it gets its own h1.
    expect(screen.getByRole('heading', { level: 1, name: 'Projet' })).toBeTruthy();
    expect(screen.getByText('Déploiement')).toBeTruthy();
    expect(screen.getByText('Accueil')).toBeTruthy();
    expect(screen.queryByText('Build')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Intégration' })).toBeNull();
  });

  it('can show one section', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ embed: '1', section: 'ops' }} />);
    expect(screen.getByText('Déploiement')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Production' })).toBeTruthy();
    expect(screen.queryByText('Accueil')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Intégration' })).toBeNull();
  });

  it('reads the card list', () => {
    expect(readCardList('a, b,,Bad')).toEqual(new Set(['a', 'b']));
    expect(readCardList('')).toBeNull();
    expect(readCardList(undefined)).toBeNull();
  });
});

describe('offline', () => {
  it('says since when the server is unreachable, after a grace period, and clears it on reconnect', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-10T14:05:00') });
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    const source = FakeEventSource.last();
    await act(async () => source.open());
    source.readyState = FakeEventSource.CONNECTING;
    await act(async () => source.emit('error'));
    expect(screen.queryByText(/^Hors ligne depuis/)).toBeNull();
    await act(async () => vi.advanceTimersByTime(OFFLINE_BANNER_MS));
    expect(screen.getByText('Hors ligne depuis 14:05')).toBeTruthy();
    await act(async () => source.open());
    expect(screen.queryByText(/^Hors ligne depuis/)).toBeNull();
  });

  it('shows the last board kept in the browser when it is newer than the page', async () => {
    installFakeIndexedDB();
    await saveBoard({ ...board, version: 9, cards: [kpi('cached', 'Copie locale')] }, '2026-12-09T22:00:00Z');
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    await vi.waitFor(() => expect(screen.getByText('Copie locale')).toBeTruthy());
  });

  it('formats the outage time, with the day once it is not today', () => {
    const now = new Date('2026-12-10T15:00:00');
    expect(formatSince(new Date('2026-12-10T14:05:00').toISOString(), now)).toBe('14:05');
    expect(formatSince(new Date('2026-12-09T22:30:00').toISOString(), now)).toBe('09/12 22:30');
  });
});

describe('desktop widget', () => {
  it('shows one card alone, without the board title or its section heading', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1', cards: 'deploy' }} />);
    expect(screen.getByText('Déploiement')).toBeTruthy();
    expect(screen.queryByText('Projet')).toBeNull();
    expect(screen.queryByText('Production')).toBeNull();
    expect(screen.queryByText('Accueil')).toBeNull();
  });

  it('keeps the board title when the desktop view lists several cards', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1', cards: 'deploy,intro' }} />);
    expect(screen.getByText('Projet')).toBeTruthy();
  });

  it('fills the window with the card: a full-height shell and a growing body', () => {
    const { container } = render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1', cards: 'deploy' }} />);
    const body = screen.getByRole('region', { name: 'Déploiement' });
    expect(body.style.flexGrow).toBe('1');
    expect(parseFloat(body.style.minHeight)).toBe(0);
    expect(container.querySelector('.astryx-app-shell')).toBeTruthy();
  });

  it('sets the background and surface opacity of a lone card, and removes them on unmount', () => {
    const root = document.documentElement;
    const { unmount } = render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1', cards: 'deploy', bg: 'translucent', alpha: '40' }} />);
    expect(root.getAttribute('data-desktop-bg')).toBe('translucent');
    expect(root.style.getPropertyValue('--desktop-alpha')).toBe('40%');
    unmount();
    expect(root.hasAttribute('data-desktop-bg')).toBe(false);
    expect(root.style.getPropertyValue('--desktop-alpha')).toBe('');
  });

  it('leaves the opacity to the style default without ?alpha=', () => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={{ desktop: '1', cards: 'deploy', bg: 'transparent' }} />);
    expect(document.documentElement.getAttribute('data-desktop-bg')).toBe('transparent');
    expect(document.documentElement.style.getPropertyValue('--desktop-alpha')).toBe('');
  });

  it.each([
    ['outside desktop mode', { cards: 'deploy', bg: 'transparent', alpha: '20' }],
    ['with several cards', { desktop: '1', cards: 'deploy,intro', bg: 'transparent', alpha: '20' }],
    ['for an unknown background', { desktop: '1', cards: 'deploy', bg: 'glass', alpha: '20' }],
  ])('ignores ?bg= and ?alpha= %s', (_, params) => {
    render(<BoardView id="main" initial={board} initialFailure={null} params={params} />);
    expect(document.documentElement.hasAttribute('data-desktop-bg')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--desktop-alpha')).toBe('');
  });

  it('reads only the known backgrounds and clamps the opacity', () => {
    expect(readDesktopBackground('translucent')).toBe('translucent');
    expect(readDesktopBackground('transparent')).toBe('transparent');
    expect(readDesktopBackground('opaque')).toBeUndefined();
    expect(readDesktopBackground(undefined)).toBeUndefined();
    expect(readDesktopAlpha('40')).toBe(40);
    expect(readDesktopAlpha('250')).toBe(100);
    expect(readDesktopAlpha('-5')).toBe(0);
    expect(readDesktopAlpha('33.6')).toBe(34);
    expect(readDesktopAlpha('')).toBeUndefined();
    expect(readDesktopAlpha('40%')).toBeUndefined();
    expect(readDesktopAlpha('1e3')).toBeUndefined();
    expect(readDesktopAlpha(undefined)).toBeUndefined();
  });
});

describe('desktop notifications', () => {
  class FakeNotification extends EventTarget {
    static permission: NotificationPermission = 'default';
    static requestPermission = vi.fn<() => Promise<NotificationPermission>>(async () => {
      FakeNotification.permission = 'granted';
      return 'granted' as NotificationPermission;
    });
    static sent: FakeNotification[] = [];
    close = vi.fn<() => void>();
    constructor(readonly title: string) {
      super();
      FakeNotification.sent.push(this);
    }
  }

  it('is opt-in from the top bar and opens the problems on click', async () => {
    window.localStorage.clear();
    vi.stubGlobal('Notification', FakeNotification);
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Activer les notifications' })));
    expect(screen.getByRole('button', { name: 'Notifications activées' })).toBeTruthy();

    vi.useFakeTimers();
    setVisibility('hidden');
    await act(async () => FakeEventSource.last().emit('board', { ...board, version: 4, cards: [...board.cards, kpi('db', 'Base', { tone: 'error' })] }));
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(FakeNotification.sent.map((n) => n.title)).toEqual(['Projet : erreur']);
    vi.spyOn(window, 'focus').mockImplementation(() => {});
    FakeNotification.sent[0]?.dispatchEvent(new Event('click'));
    expect(router.replace).toHaveBeenCalledWith('/b/main?only=issues#card-db');
  });

  it('shows a blocked permission', () => {
    FakeNotification.permission = 'denied';
    vi.stubGlobal('Notification', FakeNotification);
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    expect(screen.getByRole('button', { name: 'Notifications bloquées' })).toBeTruthy();
  });
});

describe('acknowledgements', () => {
  const alerting: BoardT = { ...board, cards: [{ id: 'disk', title: 'Disque', updatedAt: at, content: { type: 'alert', status: 'error', message: 'Plein' } } as CardT] };

  it('shows the acks streamed by the server', async () => {
    render(<BoardView id="main" initial={alerting} initialFailure={null} />);
    expect(screen.queryByText(/^Acquittée à/)).toBeNull();
    await act(async () => FakeEventSource.last().emit('feedback', [{ card: 'disk', kind: 'ack', at: '2026-12-10T08:00:00Z' }]));
    expect(screen.getByText(/^Acquittée à/)).toBeTruthy();
    // A malformed event is ignored rather than wiping the list.
    await act(async () => FakeEventSource.last().emit('feedback', { nope: true }));
    expect(screen.getByText(/^Acquittée à/)).toBeTruthy();
  });

  it('posts a click with the action headers and shows it at once', async () => {
    let answer: ((status: number) => void) | undefined;
    const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() => new Promise((resolve) => (answer = (status) => resolve(new Response(null, { status })))));
    vi.stubGlobal('fetch', fetch);
    render(<BoardView id="main" initial={alerting} initialFailure={null} />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Acquitter/ })));
    expect(screen.getByText(/^Acquittée à/)).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith('/api/boards/main/feedback', expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Board-Action': '1' } }));
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1].body))).toEqual({ card: 'disk', kind: 'ack' });
    await act(async () => answer?.(500));
    expect(screen.queryByText(/^Acquittée à/)).toBeNull();
    expect(screen.getByRole('button', { name: /^Acquitter/ })).toBeTruthy();
  });

  it('offers no ack button on a wall screen', () => {
    render(<BoardView id="main" initial={alerting} initialFailure={null} params={{ wall: '1' }} />);
    expect(screen.queryByRole('button', { name: /^Acquitter/ })).toBeNull();
  });
});

describe('offline copy', () => {
  it('ignores a kept board older than the page, or arriving after the stream', async () => {
    installFakeIndexedDB();
    await saveBoard({ ...board, version: 1, cards: [kpi('old', 'Ancienne')] });
    render(<BoardView id="main" initial={board} initialFailure={null} />);
    await act(async () => {});
    expect(screen.queryByText('Ancienne')).toBeNull();
    cleanup();

    await saveBoard({ ...board, version: 9, cards: [kpi('late', 'Tardive')] });
    render(<BoardView id="main" initial={null} initialFailure={null} />);
    // The stream answers before IndexedDB does: the live board wins.
    act(() => FakeEventSource.last().emit('board', { ...board, version: 10 }));
    await act(async () => {});
    expect(screen.queryByText('Tardive')).toBeNull();
    expect(screen.getByText('Déploiement')).toBeTruthy();
  });

  it('keeps the latest board in the browser, also when leaving before the save delay', async () => {
    vi.useFakeTimers();
    installFakeIndexedDB();
    const { unmount } = render(<BoardView id="main" initial={board} initialFailure={null} />);
    await act(async () => FakeEventSource.last().emit('board', { ...board, version: 7 }));
    await act(async () => vi.advanceTimersByTime(1_000));
    await act(async () => FakeEventSource.last().emit('board', { ...board, version: 8 }));
    unmount();
    vi.useRealTimers();
    await vi.waitFor(async () => expect((await loadBoard('main'))?.board.version).toBe(8));
  });
});
