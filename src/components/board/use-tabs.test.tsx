// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTabs, useTick } from './use-tabs';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useTabs', () => {
  it('starts from the URL and writes each selection back, keeping the rest of the address', () => {
    window.history.replaceState(null, '', '/b/main?q=api#card-x');
    const { result } = renderHook(() => useTabs({ ci: 'build' }));
    expect(result.current.tabs).toEqual({ ci: 'build' });
    act(() => result.current.select('ci', 'tests'));
    expect(result.current.tabs).toEqual({ ci: 'tests' });
    expect(window.location.search).toBe('?q=api&tab.ci=tests');
    expect(window.location.hash).toBe('#card-x');
    const before = result.current.tabs;
    act(() => result.current.select('ci', 'tests'));
    expect(result.current.tabs).toBe(before);
  });

  it('defaults to no selection', () => {
    expect(renderHook(() => useTabs()).result.current.tabs).toEqual({});
  });
});

describe('useTick', () => {
  it('counts periods while active only', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ on }) => useTick(on, 1000), { initialProps: { on: true } });
    expect(result.current).toBe(0);
    act(() => vi.advanceTimersByTime(2500));
    expect(result.current).toBe(2);
    rerender({ on: false });
    expect(result.current).toBeUndefined();
  });
});
