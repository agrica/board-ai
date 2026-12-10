'use client';

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import type { BoardT, CardT } from '@/lib/board/schema';
import { type Messages, messagesFor } from '@/lib/i18n/messages';
import { useMessages } from '@/lib/i18n/react';
import { isError } from './filter';

/**
 * Desktop notifications, opt-in per board and per browser (localStorage): a card turning to error while the board
 * is out of sight. Only transitions to error notify, never warnings nor cards already in error on load, and a burst
 * of changes (a source refreshing many cards at once) becomes one notification.
 */

export const notifyKey = (id: string) => `board-ai:notify:${id}`;
/** Errors arriving within this window after the first one are told together. */
export const BURST_MS = 3_000;

export type NotifyState = 'unsupported' | 'denied' | 'off' | 'on';

const supported = () => typeof window !== 'undefined' && 'Notification' in window;

/** Cards in error now that were not in the previous push; nothing on the first push, which is no transition. */
export function newErrors(previous: Set<string> | null, cards: CardT[]): CardT[] {
  if (previous === null) return [];
  return cards.filter((card) => isError(card) && !previous.has(card.id));
}

/** The notification's wording, in the page language (French by default). */
export function notificationText(boardTitle: string, cards: CardT[], t: Messages['notification'] = messagesFor('fr').notification): { title: string; body: string } {
  if (cards.length === 1) return { title: t.one(boardTitle), body: (cards[0] as CardT).title };
  const names = cards.slice(0, 3).map((card) => card.title).join(', ');
  return { title: t.many(boardTitle, cards.length), body: cards.length > 3 ? `${names}…` : names };
}

function readStored(id: string): boolean {
  try {
    return window.localStorage.getItem(notifyKey(id)) === '1';
  } catch {
    // Storage disabled (privacy settings): behave as opted out.
    return false;
  }
}

function store(id: string, isOn: boolean) {
  try {
    if (isOn) window.localStorage.setItem(notifyKey(id), '1');
    else window.localStorage.removeItem(notifyKey(id));
  } catch {
    // Not persisted: the choice is lost on reload.
  }
}

/**
 * The opt-in lives outside React (localStorage, the permission): an external store, so every hook instance and
 * other tabs (the storage event) agree, and the server render says 'unsupported' without a hydration mismatch.
 */
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export function notifyState(id: string): NotifyState {
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' && readStored(id) ? 'on' : 'off';
}

/** Where a click on the notification leads: the board's problems, scrolled to the card when there is only one. */
export function notificationHref(id: string, cards: CardT[]): string {
  const only = cards.length === 1 ? `#card-${(cards[0] as CardT).id}` : '';
  return `/b/${id}?only=issues${only}`;
}

/** Icons Windows can show in a notification (it ignores SVG). */
export const NOTIFICATION_ICON = '/icons/icon-192.png';

/** The message public/sw.js posts to a window already on the board when its notification is clicked. */
export const OPEN_MESSAGE = 'board-ai:open';

/** The active service worker registration, if the page has one (production builds; see register-sw.ts). */
async function activeRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    return registration?.active ? registration : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Shown through the service worker when there is one: then it is a notification of the installed app (its name and
 * icon in Windows, kept in the notification center) and a click reaches the worker even after this page object is
 * gone. Without a worker (development, a refused registration), a page notification does the same while the tab lives.
 */
export async function showBoardNotification(
  title: string,
  options: { body: string; tag: string; href: string },
  onPageClick: (href: string) => void,
): Promise<void> {
  const { href, ...rest } = options;
  const full = { ...rest, icon: NOTIFICATION_ICON, badge: NOTIFICATION_ICON, data: { url: href } };
  const registration = await activeRegistration();
  if (registration) {
    try {
      await registration.showNotification(title, full);
      return;
    } catch {
      // Refused by the worker path (permission revoked meanwhile): the page path below says the same.
    }
  }
  const notification = new Notification(title, full);
  notification.addEventListener('click', () => {
    window.focus();
    onPageClick(href);
    notification.close();
  });
}

/** Someone looking at the board needs no notification about it. */
const isWatched = () => document.visibilityState === 'visible' && document.hasFocus();

export function useDesktopNotifications(id: string, board: BoardT | null, open: (href: string) => void) {
  const state = useSyncExternalStore(
    subscribe,
    () => notifyState(id),
    (): NotifyState => 'unsupported',
  );
  const previous = useRef<Set<string> | null>(null);
  const pending = useRef(new Map<string, CardT>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const t = useMessages().notification;
  const latest = useRef({ title: board?.title ?? id, open, t });
  useEffect(() => {
    latest.current = { title: board?.title ?? id, open, t };
  });

  const flush = useCallback(() => {
    timer.current = undefined;
    const cards = [...pending.current.values()];
    pending.current.clear();
    // Read again at send time: the user may have opted out, or come back to the tab, during the burst window.
    if (cards.length === 0 || notifyState(id) !== 'on' || isWatched()) return;
    const { title, body } = notificationText(latest.current.title, cards, latest.current.t);
    // The tag replaces an older notification of this board still on screen instead of stacking a new one, also
    // when two windows show the same board and both see the error.
    void showBoardNotification(title, { body, tag: `board-ai-${id}`, href: notificationHref(id, cards) }, (href) => latest.current.open(href));
  }, [id]);

  // A click on a notification shown by the worker, while this window is on the board: navigate in place.
  useEffect(() => {
    const workers = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
    if (!workers) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; href?: unknown } | null;
      if (data?.type !== OPEN_MESSAGE || typeof data.href !== 'string') return;
      if (data.href === `/b/${id}` || data.href.startsWith(`/b/${id}?`) || data.href.startsWith(`/b/${id}#`)) latest.current.open(data.href);
    };
    workers.addEventListener('message', onMessage);
    // Messages from the worker wait in a queue until this is called (or onmessage is set).
    workers.startMessages?.();
    return () => workers.removeEventListener('message', onMessage);
  }, [id]);

  const cards = board?.cards;
  useEffect(() => {
    if (!cards) return;
    const fresh = newErrors(previous.current, cards);
    previous.current = new Set(cards.filter(isError).map((card) => card.id));
    if (fresh.length === 0 || notifyState(id) !== 'on') return;
    for (const card of fresh) pending.current.set(card.id, card);
    timer.current ??= setTimeout(flush, BURST_MS);
  }, [cards, flush, id]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const toggle = useCallback(async () => {
    if (!supported()) return;
    if (notifyState(id) === 'on') store(id, false);
    // Asked only on this click: browsers block permission prompts that no user gesture started.
    else if ((Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission()) === 'granted') store(id, true);
    changed();
  }, [id]);

  return { state, toggle };
}
