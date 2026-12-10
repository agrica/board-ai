// @vitest-environment happy-dom
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardT, CardT } from '@/lib/board/schema';
import { LOOSE_SLIDE, presentSlides, readPresent, readStep, usePresentation, withTransition, writeStep, type Slide } from './use-present';

const card = (id: string, section?: string): CardT => ({ id, title: id, section, updatedAt: 'x', content: { type: 'kpi', value: 1 } });
const board = {
  id: 'main',
  title: 'Projet',
  columns: 12,
  sections: [
    { id: 'a', title: 'A', description: 'Première' },
    { id: 'empty', title: 'Vide' },
    { id: 'b', title: 'B' },
  ],
  cards: [card('x'), card('a1', 'a'), card('b1', 'b')],
  createdAt: 'x',
  updatedAt: 'x',
  version: 1,
} as BoardT;

beforeEach(() => {
  window.history.replaceState(null, '', '/b/main?present=1');
  Reflect.deleteProperty(document, 'startViewTransition');
});
afterEach(cleanup);

describe('slides', () => {
  it('makes one slide for loose cards then one per section with cards', () => {
    const slides = presentSlides(board);
    expect(slides.map((s) => s.id)).toEqual([LOOSE_SLIDE, 'a', 'b']);
    expect(slides[0]?.title).toBe('Projet');
    expect(slides[1]?.description).toBe('Première');
    expect(presentSlides(board, [card('b1', 'b')]).map((s) => s.id)).toEqual(['b']);
    expect(presentSlides(null)).toEqual([]);
  });

  it('reads what Claude presents, ignoring malformed values', () => {
    expect(readPresent({ ...board, present: { section: 'b', follow: true } } as BoardT)).toEqual({ section: 'b', follow: true });
    expect(readPresent({ ...board, present: { section: '../x', follow: 'yes' } } as unknown as BoardT)).toEqual({ section: undefined, follow: false });
    expect(readPresent(board)).toEqual({ follow: false });
    expect(readPresent(null)).toEqual({ follow: false });
  });

  it('reads a 1-based step, clamped', () => {
    expect(readStep('2', 3)).toBe(1);
    expect(readStep('9', 3)).toBe(2);
    expect(readStep('0', 3)).toBe(0);
    expect(readStep('x', 3)).toBe(0);
    expect(readStep('2', 0)).toBe(0);
    expect(writeStep('?present=1&step=1', 2)).toBe('?present=1&step=3');
  });
});

describe('withTransition', () => {
  it('uses the View Transitions API when there is one', () => {
    const start = vi.fn<(update: () => void) => void>((update) => update());
    Object.defineProperty(document, 'startViewTransition', { configurable: true, value: start });
    const update = vi.fn<() => void>();
    withTransition(update);
    expect(start).toHaveBeenCalled();
    expect(update).toHaveBeenCalled();
  });

  it('applies the change at once under reduced motion or without the API', () => {
    const start = vi.fn<() => void>();
    Object.defineProperty(document, 'startViewTransition', { configurable: true, value: start });
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const update = vi.fn<() => void>();
    withTransition(update);
    expect(start).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalled();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    Reflect.deleteProperty(document, 'startViewTransition');
    withTransition(update);
    expect(update).toHaveBeenCalledTimes(2);
  });
});

const slides: Slide[] = presentSlides(board);
const press = (key: string, extra: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(window, { key, ...extra });

describe('usePresentation', () => {
  it('moves with the keyboard and keeps the step in the URL', () => {
    const { result } = renderHook(() => usePresentation({ slides, isActive: true, initialStep: '2', present: { follow: false } }));
    expect(result.current.index).toBe(1);
    expect(result.current.count).toBe(3);
    act(() => void press('ArrowRight'));
    expect(result.current.index).toBe(2);
    expect(window.location.search).toBe('?present=1&step=3');
    act(() => void press(' '));
    expect(result.current.index).toBe(2);
    act(() => void press('ArrowLeft'));
    act(() => void press('PageUp'));
    expect(result.current.index).toBe(0);
    act(() => void press('End'));
    expect(result.current.index).toBe(2);
    act(() => void press('Home'));
    expect(result.current.index).toBe(0);
    act(() => void press('PageDown'));
    expect(result.current.slide?.id).toBe('a');
    act(() => result.current.previous());
    act(() => result.current.next());
    expect(result.current.index).toBe(1);
  });

  it('ignores modified keys, other keys and typing in a field', () => {
    const { result } = renderHook(() => usePresentation({ slides, isActive: true, present: { follow: false } }));
    act(() => void press('ArrowRight', { ctrlKey: true }));
    act(() => void press('x'));
    const input = document.createElement('input');
    document.body.append(input);
    act(() => void fireEvent.keyDown(input, { key: 'ArrowRight' }));
    expect(result.current.index).toBe(0);
    input.remove();
  });

  it('leaves Space and the arrows to a focused control or a widget that handled them', () => {
    const { result } = renderHook(() => usePresentation({ slides, isActive: true, present: { follow: false } }));
    const button = document.createElement('button');
    const tree = document.createElement('ul');
    tree.setAttribute('role', 'tree');
    const item = document.createElement('li');
    item.setAttribute('role', 'treeitem');
    tree.append(item);
    document.body.append(button, tree);
    act(() => void fireEvent.keyDown(button, { key: ' ' }));
    act(() => void fireEvent.keyDown(item, { key: 'ArrowRight' }));
    expect(result.current.index).toBe(0);
    const handled = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    handled.preventDefault();
    act(() => void window.dispatchEvent(handled));
    expect(result.current.index).toBe(0);
    // An arrow on a plain button and the same key on the slide content still move.
    act(() => void fireEvent.keyDown(button, { key: 'ArrowRight' }));
    expect(result.current.index).toBe(1);
    act(() => void fireEvent.keyDown(document.body, { key: 'ArrowRight' }));
    expect(result.current.index).toBe(2);
    button.remove();
    tree.remove();
  });

  it('does nothing while inactive or without slides', () => {
    const { result } = renderHook(() => usePresentation({ slides, isActive: false, present: { follow: false } }));
    act(() => void press('ArrowRight'));
    expect(result.current.index).toBe(0);
    const empty = renderHook(() => usePresentation({ slides: [], isActive: true, present: { follow: false } }));
    act(() => empty.result.current.next());
    expect(empty.result.current.slide).toBeUndefined();
  });

  it("follows Claude's section until the user navigates, then on request", async () => {
    const { result, rerender } = renderHook(({ section }) => usePresentation({ slides, isActive: true, present: { section, follow: true } }), {
      initialProps: { section: 'b' },
    });
    await act(async () => {});
    expect(result.current.slide?.id).toBe('b');
    expect(result.current.canFollow).toBe(false);

    rerender({ section: 'a' });
    await act(async () => {});
    expect(result.current.slide?.id).toBe('a');

    act(() => void press('ArrowLeft'));
    expect(result.current.index).toBe(0);
    expect(result.current.canFollow).toBe(true);
    rerender({ section: 'b' });
    await act(async () => {});
    expect(result.current.index).toBe(0);

    act(() => result.current.follow());
    await act(async () => {});
    expect(result.current.slide?.id).toBe('b');
  });
});
