// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CYCLE_DEFAULT_S, DESKTOP_ATTRIBUTE, IDLE_CURSOR_ATTRIBUTE, IDLE_CURSOR_MS, cycleHref, nextInCycle, readCycle, useCycle, useDesktopMode, useFullscreen, useIdleCursor, useWakeLock } from './use-wall';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function stubVisibility(initial: DocumentVisibilityState) {
  let state = initial;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  return (next: DocumentVisibilityState) => {
    state = next;
    document.dispatchEvent(new Event('visibilitychange'));
  };
}

describe('cycle parameters', () => {
  it('keeps valid unique ids and clamps the period', () => {
    expect(readCycle('ops, main,ops,../x,', '5')).toEqual({ ids: ['ops', 'main'], every: 10 });
    expect(readCycle('ops', '999999')).toEqual({ ids: ['ops'], every: 86_400 });
    expect(readCycle('ops', undefined)).toEqual({ ids: ['ops'], every: CYCLE_DEFAULT_S });
    expect(readCycle('ops', 'soon')?.every).toBe(CYCLE_DEFAULT_S);
    expect(readCycle('', '30')).toBeNull();
    expect(readCycle(null, null)).toBeNull();
  });

  it('goes round and restarts from a board outside the rotation', () => {
    const cycle = { ids: ['a', 'b'], every: 60 };
    expect(nextInCycle(cycle, 'a')).toBe('b');
    expect(nextInCycle(cycle, 'b')).toBe('a');
    expect(nextInCycle(cycle, 'z')).toBe('a');
  });

  it('builds the next URL in wall mode, keeping the other parameters', () => {
    expect(cycleHref('b', '?cycle=a,b&q=api')).toBe('/b/b?cycle=a%2Cb&q=api&wall=1');
  });

  it('navigates after the period, and not at all with a single board', () => {
    vi.useFakeTimers();
    const navigate = vi.fn<(href: string) => void>();
    const { rerender } = renderHook(({ ids }) => useCycle({ ids, every: 30 }, 'a', navigate), { initialProps: { ids: ['a', 'b'] } });
    vi.advanceTimersByTime(29_999);
    expect(navigate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(navigate).toHaveBeenCalledWith(expect.stringMatching(/^\/b\/b\?.*wall=1/));
    navigate.mockClear();
    rerender({ ids: ['a'] });
    vi.advanceTimersByTime(60_000);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('does nothing without a cycle', () => {
    vi.useFakeTimers();
    const navigate = vi.fn<(href: string) => void>();
    renderHook(() => useCycle(null, 'a', navigate));
    vi.advanceTimersByTime(100_000);
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('useFullscreen', () => {
  it('toggles the document and follows fullscreenchange', async () => {
    let element: Element | null = null;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => element });
    const change = (next: Element | null) => {
      element = next;
      document.dispatchEvent(new Event('fullscreenchange'));
    };
    document.documentElement.requestFullscreen = vi.fn<() => Promise<void>>(async () => change(document.documentElement));
    document.exitFullscreen = vi.fn<() => Promise<void>>(async () => change(null));

    const { result } = renderHook(() => useFullscreen());
    expect(result.current.isFullscreen).toBe(false);
    await act(async () => result.current.toggle());
    expect(document.documentElement.requestFullscreen).toHaveBeenCalled();
    expect(result.current.isFullscreen).toBe(true);
    await act(async () => result.current.toggle());
    expect(document.exitFullscreen).toHaveBeenCalled();
    expect(result.current.isFullscreen).toBe(false);
  });

  it('stays as is when the browser refuses', async () => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
    document.documentElement.requestFullscreen = vi.fn<() => Promise<void>>(() => Promise.reject(new Error('no gesture')));
    const { result } = renderHook(() => useFullscreen());
    await act(async () => result.current.toggle());
    expect(result.current.isFullscreen).toBe(false);
  });
});

function stubWakeLock(request: () => Promise<WakeLockSentinel>) {
  const wakeLock = { request: vi.fn<(type: 'screen') => Promise<WakeLockSentinel>>(request) };
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: wakeLock });
  return wakeLock;
}
const sentinel = () => ({ release: vi.fn<() => Promise<void>>(async () => {}) }) as unknown as WakeLockSentinel;

describe('useWakeLock', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'wakeLock');
  });

  it('takes the lock, takes it again when the tab comes back, and releases it on unmount', async () => {
    const setVisibility = stubVisibility('visible');
    const first = sentinel();
    const second = sentinel();
    const wakeLock = stubWakeLock(vi.fn<() => Promise<WakeLockSentinel>>().mockResolvedValueOnce(first).mockResolvedValueOnce(second));
    const { unmount } = renderHook(() => useWakeLock(true));
    await act(async () => {});
    expect(wakeLock.request).toHaveBeenCalledWith('screen');

    await act(async () => setVisibility('hidden'));
    expect(wakeLock.request).toHaveBeenCalledTimes(1);
    await act(async () => setVisibility('visible'));
    expect(wakeLock.request).toHaveBeenCalledTimes(2);

    unmount();
    expect(second.release).toHaveBeenCalled();
  });

  it('releases a lock granted after unmount and survives a refusal', async () => {
    stubVisibility('visible');
    const late = sentinel();
    let grant: ((s: WakeLockSentinel) => void) | undefined;
    stubWakeLock(() => new Promise((resolve) => (grant = resolve)));
    const { unmount } = renderHook(() => useWakeLock(true));
    unmount();
    await act(async () => grant?.(late));
    expect(late.release).toHaveBeenCalled();

    stubWakeLock(() => Promise.reject(new Error('denied')));
    renderHook(() => useWakeLock(true));
    await act(async () => {});
  });

  it('does nothing outside wall mode or without the API', () => {
    const wakeLock = stubWakeLock(async () => sentinel());
    renderHook(() => useWakeLock(false));
    expect(wakeLock.request).not.toHaveBeenCalled();
    Reflect.deleteProperty(navigator, 'wakeLock');
    expect(() => renderHook(() => useWakeLock(true))).not.toThrow();
  });
});

describe('useIdleCursor', () => {
  it('hides the pointer after inactivity and shows it again on movement', () => {
    vi.useFakeTimers();
    const root = document.documentElement;
    const isIdle = () => root.hasAttribute(IDLE_CURSOR_ATTRIBUTE);
    const { unmount } = renderHook(() => useIdleCursor(true));
    expect(isIdle()).toBe(false);
    vi.advanceTimersByTime(IDLE_CURSOR_MS);
    expect(isIdle()).toBe(true);
    window.dispatchEvent(new Event('pointermove'));
    expect(isIdle()).toBe(false);
    vi.advanceTimersByTime(IDLE_CURSOR_MS);
    expect(isIdle()).toBe(true);
    unmount();
    expect(isIdle()).toBe(false);
  });

  it('leaves the pointer alone outside wall mode', () => {
    vi.useFakeTimers();
    renderHook(() => useIdleCursor(false));
    vi.advanceTimersByTime(IDLE_CURSOR_MS * 2);
    expect(document.documentElement.hasAttribute(IDLE_CURSOR_ATTRIBUTE)).toBe(false);
  });
});

function link(href: string) {
  const a = document.createElement('a');
  a.href = href;
  const inner = document.createElement('span');
  a.append(inner);
  document.body.append(a);
  return { a, inner };
}

describe('desktop mode', () => {
  it('marks the page and keeps links and forms from navigating the wallpaper away', () => {
    const { a, inner } = link('https://example.com/');
    const form = document.createElement('form');
    document.body.append(form);
    const reached = vi.fn<() => void>();
    a.addEventListener('click', reached);
    const { unmount } = renderHook(() => useDesktopMode(true));
    expect(document.documentElement.hasAttribute(DESKTOP_ATTRIBUTE)).toBe(true);

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    inner.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(reached).not.toHaveBeenCalled();
    const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
    a.dispatchEvent(middle);
    expect(middle.defaultPrevented).toBe(true);
    const submit = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(submit);
    expect(submit.defaultPrevented).toBe(true);

    // Anything but a link still gets its clicks (tabs, quiz answers).
    const button = document.createElement('button');
    document.body.append(button);
    const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
    button.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);

    unmount();
    expect(document.documentElement.hasAttribute(DESKTOP_ATTRIBUTE)).toBe(false);
    const after = new MouseEvent('click', { bubbles: true, cancelable: true });
    inner.dispatchEvent(after);
    expect(reached).toHaveBeenCalledTimes(1);
    a.remove();
    form.remove();
    button.remove();
  });

  it('does nothing when inactive', () => {
    renderHook(() => useDesktopMode(false));
    expect(document.documentElement.hasAttribute(DESKTOP_ATTRIBUTE)).toBe(false);
  });
});
