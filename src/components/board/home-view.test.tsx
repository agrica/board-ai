// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeEventSource } from '@/test/fake-event-source';
import { HomeView } from './home-view';

beforeEach(() => FakeEventSource.install());
afterEach(cleanup);

describe('HomeView', () => {
  it('shows how to connect when there is no board yet', () => {
    render(<HomeView initial={[]} />);
    expect(screen.getByText("Aucun board pour l'instant")).toBeTruthy();
  });

  it('lists boards and follows the live list', async () => {
    render(<HomeView initial={[{ id: 'main', title: 'Principal', updatedAt: '2026-12-10T08:00:00Z', cardCount: 1 }]} />);
    expect(screen.getByText('Principal')).toBeTruthy();
    expect(screen.getByText('1 carte · main')).toBeTruthy();

    await act(async () =>
      FakeEventSource.last().emit('boards', [{ id: 'ops', title: 'Ops', subtitle: 'Prod', updatedAt: '2026-12-10T09:00:00Z', cardCount: 4 }]),
    );
    expect(screen.queryByText('Principal')).toBeNull();
    expect(screen.getByText('Prod · 4 cartes · ops')).toBeTruthy();
  });

  it('shows whether the list is live', async () => {
    render(<HomeView initial={[]} />);
    const source = FakeEventSource.last();
    expect(source.url).toBe('/api/boards/stream');
    expect(screen.getByText('Connexion…')).toBeTruthy();
    await act(async () => source.emit('open'));
    expect(screen.getByText('En direct')).toBeTruthy();
    await act(async () => source.emit('error'));
    expect(screen.getByText('Hors ligne, reconnexion…')).toBeTruthy();
    source.readyState = FakeEventSource.CLOSED;
    await act(async () => source.emit('error'));
    expect(screen.getByText('Déconnecté, rechargez la page')).toBeTruthy();
    await act(async () => source.emit('boards', []));
    expect(screen.getByText('En direct')).toBeTruthy();
  });
});
