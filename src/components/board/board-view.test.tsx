// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardT } from '@/lib/board/schema';
import { FakeEventSource } from '@/test/fake-event-source';
import { BoardView, scaledSpan } from './board-view';

const at = '2026-12-10T08:00:00Z';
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

beforeEach(() => FakeEventSource.install());
afterEach(cleanup);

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

  it('subscribes to its stream and applies pushed updates', async () => {
    const { unmount } = render(<BoardView id="main" initial={board} initialFailure={null} />);
    const source = FakeEventSource.last();
    expect(source.url).toBe('/api/boards/main/stream');
    expect(screen.getByText('Connexion…')).toBeTruthy();

    await act(async () => source.emit('open'));
    expect(screen.getByText('En direct')).toBeTruthy();

    await act(async () => source.emit('board', { ...board, title: 'Projet renommé', cards: [] }));
    expect(screen.getAllByText('Projet renommé').length).toBeGreaterThan(0);
    expect(document.title).toBe('Projet renommé · Board AI');

    await act(async () => source.emit('error'));
    expect(screen.getByText('Hors ligne, reconnexion…')).toBeTruthy();

    // The browser stops retrying once the stream is CLOSED: tell the user a reload is needed.
    source.readyState = FakeEventSource.CLOSED;
    await act(async () => source.emit('error'));
    expect(screen.getByText('Déconnecté, rechargez la page')).toBeTruthy();

    unmount();
    expect(source.closed).toBe(true);
  });

  it('explains how to fill a missing board', () => {
    render(<BoardView id="ghost" initial={null} initialFailure={null} />);
    expect(screen.getByRole('heading', { level: 1, name: 'ghost' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: "Le board « ghost » n'existe pas encore" })).toBeTruthy();
    expect(screen.getByText(/^Demandez par exemple à Claude/)).toBeTruthy();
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
