// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import { BoardContext, type BoardContextValue, CardSlot, CardTabs } from './card-tabs';

afterEach(cleanup);

const card = (id: string, title: string): CardT => ({ id, title, updatedAt: '2026-12-10T08:00:00Z', content: { type: 'kpi', value: 1 } });

describe('card slots outside a board', () => {
  it('render with the default context: no acks, first tab open', () => {
    render(<CardSlot card={card('a', 'Seule')} />);
    expect(screen.getByRole('heading', { name: 'Seule' })).toBeTruthy();
    cleanup();
    render(<CardTabs group="g" cards={[card('a', 'Un'), card('b', 'Deux')]} />);
    expect(screen.getByRole('tabpanel', { name: 'Un' })).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
  });
});

const value = (isOffline: boolean): BoardContextValue => ({
  board: 'main',
  isWall: false,
  isOffline,
  now: undefined,
  tabs: {},
  selectTab: () => {},
  rotation: undefined,
  acksFor: () => [],
  handlerFor: () => async () => true,
});
const bad = (id: string, status: 'error' | 'warning'): CardT => ({ id, title: id, updatedAt: '2026-12-10T08:00:00Z', content: { type: 'kpi', value: 1, status } });

describe('card slots on a board', () => {
  const alert: CardT = { id: 'hot', title: 'Chaud', updatedAt: '2026-12-10T08:00:00Z', content: { type: 'alert', status: 'warning', message: 'Disque plein' } };

  it('offers the acknowledge button online only: offline a click could not be sent', () => {
    render(
      <BoardContext value={value(false)}>
        <CardSlot card={alert} />
      </BoardContext>,
    );
    expect(screen.getByRole('button', { name: 'Acquitter : Disque plein' })).toBeTruthy();
    cleanup();
    render(
      <BoardContext value={value(true)}>
        <CardSlot card={alert} />
      </BoardContext>,
    );
    expect(screen.queryByRole('button', { name: /Acquitter/ })).toBeNull();
  });

  it('tells an error tab from a warning tab without color', () => {
    render(<CardTabs group="g" cards={[card('a', 'Un'), bad('err', 'error'), bad('warn', 'warning')]} />);
    expect(screen.getByLabelText('Erreur dans cet onglet').textContent).toContain('!');
    expect(screen.getByLabelText('Avertissement dans cet onglet').textContent).toContain('?');
  });
});
