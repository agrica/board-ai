// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BoardT } from '@/lib/board/schema';
import { FakeEventSource } from '@/test/fake-event-source';
import { BoardView } from './board-view';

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

    unmount();
    expect(source.closed).toBe(true);
  });

  it('explains how to fill a missing board and shows read failures', async () => {
    render(<BoardView id="ghost" initial={null} initialFailure={null} />);
    expect(screen.getByText("Le board « ghost » n'existe pas encore")).toBeTruthy();
    await act(async () => FakeEventSource.last().emit('failure', { message: 'ghost.json is not a valid board' }));
    expect(screen.getByText('ghost.json is not a valid board')).toBeTruthy();
  });
});
