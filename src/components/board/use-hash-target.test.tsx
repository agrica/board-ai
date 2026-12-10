// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardElement, hashCard, scrollToCard, useHashTarget, useScrollToTarget } from './use-hash-target';

let scrolled: Element[] = [];
beforeEach(() => {
  scrolled = [];
  Element.prototype.scrollIntoView = vi.fn<(this: Element) => void>(function (this: Element) {
    scrolled.push(this);
  });
  document.body.innerHTML = '';
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('card fragments', () => {
  it('reads #card-<id> only, with a valid id', () => {
    expect(hashCard('#card-cpu')).toBe('cpu');
    expect(hashCard('#card-a%2Db')).toBe('a-b');
    expect(hashCard('#card-Bad!')).toBeUndefined();
    expect(hashCard('#top')).toBeUndefined();
    expect(hashCard('')).toBeUndefined();
  });

  it('finds a card by its cell or by the tab block holding it', () => {
    document.body.innerHTML = '<p id="card-a"></p><p data-cards="b c"></p>';
    expect(cardElement('a')?.id).toBe('card-a');
    expect(cardElement('c')?.getAttribute('data-cards')).toBe('b c');
    expect(cardElement('zz')).toBeNull();
    expect(cardElement('"]')).toBeNull();
  });

  it('scrolls without animation under reduced motion', () => {
    document.body.innerHTML = '<p id="card-a"></p>';
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce') }));
    expect(scrollToCard('a')).toBe(true);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'auto' });
    expect(scrollToCard('zz')).toBe(false);
  });
});

describe('useHashTarget', () => {
  it('follows the fragment on load and on hashchange', () => {
    window.history.replaceState(null, '', '/b/main#card-a');
    const { result } = renderHook(() => useHashTarget());
    expect(result.current).toBe('a');
    window.history.replaceState(null, '', '/b/main#card-b');
    act(() => window.dispatchEvent(new Event('hashchange')));
    expect(result.current).toBe('b');
  });
});

describe('useScrollToTarget', () => {
  it('waits for the board and the card, then scrolls once per target', async () => {
    vi.useFakeTimers();
    const { rerender } = renderHook(({ target, ready }) => useScrollToTarget(target, ready), { initialProps: { target: 'a' as string | undefined, ready: null as unknown } });
    await act(async () => vi.advanceTimersByTime(50));
    expect(scrolled).toHaveLength(0);

    rerender({ target: 'a', ready: 1 });
    await act(async () => vi.advanceTimersByTime(50));
    expect(scrolled).toHaveLength(0);

    document.body.innerHTML = '<p id="card-a"></p>';
    rerender({ target: 'a', ready: 2 });
    await act(async () => vi.advanceTimersByTime(50));
    expect(scrolled).toHaveLength(1);

    rerender({ target: 'a', ready: 3 });
    await act(async () => vi.advanceTimersByTime(50));
    expect(scrolled).toHaveLength(1);
    rerender({ target: undefined, ready: 4 });
    vi.useRealTimers();
  });
});
