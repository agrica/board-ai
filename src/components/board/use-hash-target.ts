'use client';

import { useEffect, useState } from 'react';
import { ID_PATTERN } from '@/lib/board/schema-plain';

const PREFIX = '#card-';

/** The card a #card-<id> fragment points at; anything else (or an id no card could have) is no target. */
export function hashCard(hash: string): string | undefined {
  if (!hash.startsWith(PREFIX)) return undefined;
  const id = decodeURIComponent(hash.slice(PREFIX.length));
  return ID_PATTERN.test(id) ? id : undefined;
}

/**
 * The element showing a card: its own grid cell, or the tab block that holds it (data-cards lists the block's cards).
 * Ids are checked against ID_PATTERN first, so they are safe inside the attribute selector unescaped.
 */
export function cardElement(id: string): Element | null {
  if (!ID_PATTERN.test(id)) return null;
  return document.getElementById(`card-${id}`) ?? document.querySelector(`[data-cards~="${id}"]`);
}

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export function scrollToCard(id: string): boolean {
  const element = cardElement(id);
  if (!element) return false;
  element.scrollIntoView?.({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  return true;
}

/** Follows the URL fragment: on load and on every hashchange (a link to #card-x on the same board). */
export function useHashTarget(): string | undefined {
  const [target, setTarget] = useState<string>();
  useEffect(() => {
    const read = () => setTarget(hashCard(window.location.hash));
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  return target;
}

/**
 * Scrolls to the target once it is on screen. The board may arrive after the fragment is read (stream, offline cache),
 * so this waits for `ready` (the board) and retries on every change of it until the card is found, then stays put for that target: a later board
 * push must not yank the page back while the user reads elsewhere.
 */
export function useScrollToTarget(target: string | undefined, ready: unknown) {
  const [done, setDone] = useState<string>();
  useEffect(() => {
    if (target === undefined || done === target || !ready) return;
    // On the next task, once a tab just switched to the target has been committed to the DOM.
    const timer = setTimeout(() => {
      if (scrollToCard(target)) setDone(target);
    }, 0);
    return () => clearTimeout(timer);
  }, [target, ready, done]);
}
