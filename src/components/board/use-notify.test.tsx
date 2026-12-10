// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardT, CardT } from '@/lib/board/schema';
import { BURST_MS, newErrors, notificationText, notifyKey, notifyState, useDesktopNotifications } from './use-notify';

const card = (id: string, status?: string): CardT => ({ id, title: id.toUpperCase(), updatedAt: 'x', content: { type: 'kpi', value: 1, ...(status ? { status } : {}) } }) as CardT;
const board = (cards: CardT[], version = 1) => ({ id: 'main', title: 'Projet', columns: 12, sections: [], cards, createdAt: 'x', updatedAt: 'x', version }) as BoardT;

class FakeNotification extends EventTarget {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn<() => Promise<NotificationPermission>>(async () => FakeNotification.permission);
  static sent: FakeNotification[] = [];
  close = vi.fn<() => void>();
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    super();
    FakeNotification.sent.push(this);
  }
}

function watching(isWatched: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (isWatched ? 'visible' : 'hidden') });
  vi.spyOn(document, 'hasFocus').mockReturnValue(isWatched);
}

beforeEach(() => {
  FakeNotification.permission = 'default';
  FakeNotification.sent = [];
  FakeNotification.requestPermission.mockReset();
  vi.stubGlobal('Notification', FakeNotification);
  window.localStorage.clear();
  watching(false);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('error transitions', () => {
  it('reports cards newly in error, nothing on the first push', () => {
    expect(newErrors(null, [card('a', 'error')])).toEqual([]);
    expect(newErrors(new Set(['a']), [card('a', 'error'), card('b', 'critical'), card('c', 'warning')]).map((c) => c.id)).toEqual(['b']);
  });

  it('names one card, or counts several', () => {
    expect(notificationText('Projet', [card('a')])).toEqual({ title: 'Projet : erreur', body: 'A' });
    expect(notificationText('Projet', [card('a'), card('b')])).toEqual({ title: 'Projet : 2 cartes en erreur', body: 'A, B' });
    expect(notificationText('Projet', ['a', 'b', 'c', 'd'].map((id) => card(id))).body).toBe('A, B, C…');
  });

  it('knows when notifications cannot be used', () => {
    FakeNotification.permission = 'denied';
    expect(notifyState('main')).toBe('denied');
    vi.stubGlobal('Notification', undefined);
    Reflect.deleteProperty(window, 'Notification');
    expect(notifyState('main')).toBe('unsupported');
  });
});

describe('useDesktopNotifications', () => {
  const open = vi.fn<(href: string) => void>();

  it('asks for permission on opt-in, then notifies a burst of errors once, opening the problems on click', async () => {
    vi.useFakeTimers();
    FakeNotification.requestPermission.mockImplementation(async () => {
      FakeNotification.permission = 'granted';
      return 'granted';
    });
    const { result, rerender } = renderHook(({ b }) => useDesktopNotifications('main', b, open), { initialProps: { b: board([card('a'), card('b')]) } });
    expect(result.current.state).toBe('off');
    await act(async () => result.current.toggle());
    expect(result.current.state).toBe('on');
    expect(window.localStorage.getItem(notifyKey('main'))).toBe('1');

    rerender({ b: board([card('a', 'error'), card('b')], 2) });
    rerender({ b: board([card('a', 'error'), card('b', 'fatal')], 3) });
    act(() => vi.advanceTimersByTime(BURST_MS - 1));
    expect(FakeNotification.sent).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1));
    expect(FakeNotification.sent).toHaveLength(1);
    const sent = FakeNotification.sent[0] as FakeNotification;
    expect(sent.title).toBe('Projet : 2 cartes en erreur');
    expect(sent.options.tag).toBe('board-ai-main');

    vi.spyOn(window, 'focus').mockImplementation(() => {});
    sent.dispatchEvent(new Event('click'));
    expect(open).toHaveBeenCalledWith('/b/main?only=issues');
    expect(sent.close).toHaveBeenCalled();

    await act(async () => result.current.toggle());
    expect(result.current.state).toBe('off');
    expect(window.localStorage.getItem(notifyKey('main'))).toBeNull();
  });

  it('stays quiet when opted out, for warnings, for errors already there, and while the board is watched', () => {
    vi.useFakeTimers();
    FakeNotification.permission = 'granted';
    const { rerender } = renderHook(({ b }) => useDesktopNotifications('main', b, open), { initialProps: { b: board([card('a', 'error')]) as BoardT | null } });
    rerender({ b: board([card('a', 'error'), card('b', 'error')], 2) });
    act(() => vi.advanceTimersByTime(BURST_MS));
    expect(FakeNotification.sent).toHaveLength(0);

    window.localStorage.setItem(notifyKey('main'), '1');
    rerender({ b: board([card('a', 'error'), card('b', 'error'), card('c', 'warning')], 3) });
    act(() => vi.advanceTimersByTime(BURST_MS));
    expect(FakeNotification.sent).toHaveLength(0);

    watching(true);
    rerender({ b: board([card('d', 'error')], 4) });
    act(() => vi.advanceTimersByTime(BURST_MS));
    expect(FakeNotification.sent).toHaveLength(0);
    rerender({ b: null });
  });

  it('records a refusal', async () => {
    FakeNotification.requestPermission.mockImplementation(async () => {
      FakeNotification.permission = 'denied';
      return 'denied';
    });
    const { result } = renderHook(() => useDesktopNotifications('main', null, open));
    await act(async () => result.current.toggle());
    expect(result.current.state).toBe('denied');
  });

  it('behaves as opted out when storage is unavailable', async () => {
    FakeNotification.permission = 'granted';
    vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const { result } = renderHook(() => useDesktopNotifications('main', null, open));
    expect(result.current.state).toBe('off');
    await act(async () => result.current.toggle());
    expect(result.current.state).toBe('off');
  });

  it('does nothing without the API', async () => {
    Reflect.deleteProperty(window, 'Notification');
    vi.stubGlobal('Notification', undefined);
    Reflect.deleteProperty(globalThis, 'Notification');
    const { result } = renderHook(() => useDesktopNotifications('main', null, open));
    expect(result.current.state).toBe('unsupported');
    await act(async () => result.current.toggle());
  });
});
