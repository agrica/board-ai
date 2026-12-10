'use client';

import { useCallback, useEffect, useState } from 'react';
import { ID_PATTERN } from '@/lib/board/schema-plain';

/** Wall mode: a board left on a TV or a spare screen, read from afar and never touched. */

export const IDLE_CURSOR_MS = 3_000;
export const CYCLE_DEFAULT_S = 60;
const CYCLE_MIN_S = 10;
const CYCLE_MAX_S = 86_400;

export type Cycle = { ids: string[]; every: number };

/** Reads ?cycle=a,b&every=60; ignores ids that cannot be boards and returns null when nothing is left to rotate. */
export function readCycle(cycle: string | null | undefined, every: string | null | undefined): Cycle | null {
  const ids = [...new Set((cycle ?? '').split(',').map((s) => s.trim()).filter((s) => ID_PATTERN.test(s)))];
  if (ids.length === 0) return null;
  const seconds = Number.parseInt(every ?? '', 10);
  const clamped = Number.isFinite(seconds) ? Math.min(CYCLE_MAX_S, Math.max(CYCLE_MIN_S, seconds)) : CYCLE_DEFAULT_S;
  return { ids, every: clamped };
}

/** The board after `id` in the rotation; a board outside it starts the rotation over. */
export function nextInCycle(cycle: Cycle, id: string): string {
  const at = cycle.ids.indexOf(id);
  return cycle.ids[(at + 1) % cycle.ids.length] ?? id;
}

/** URL of the next board, keeping the query (filters included) so the wall looks the same on every board. */
export function cycleHref(next: string, search: string): string {
  const params = new URLSearchParams(search);
  params.set('wall', '1');
  return `/b/${next}?${params.toString()}`;
}

export function useCycle(cycle: Cycle | null, id: string, navigate: (href: string) => void) {
  useEffect(() => {
    if (!cycle) return;
    const next = nextInCycle(cycle, id);
    if (next === id) return;
    const timer = setTimeout(() => navigate(cycleHref(next, window.location.search)), cycle.every * 1000);
    return () => clearTimeout(timer);
  }, [cycle, id, navigate]);
}

export function useFullscreen() {
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const sync = () => setIsFullscreen(document.fullscreenElement != null);
    sync();
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);
  const toggle = useCallback(() => {
    // Both reject when the browser refuses (no user gesture, iframe policy): nothing to do but stay as is.
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  }, []);
  return { isFullscreen, toggle };
}

/** Keeps the screen awake; the browser drops the lock whenever the tab is hidden, so it is taken again on return. */
export function useWakeLock(isActive: boolean) {
  useEffect(() => {
    if (!isActive || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let isDone = false;
    const acquire = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (sentinel) => {
          if (isDone) void sentinel.release();
          else lock = sentinel;
        },
        // Refused (battery saver, permissions policy): the screen may sleep, nothing else breaks.
        () => {},
      );
    };
    acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      isDone = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release();
    };
  }, [isActive]);
}

/** Set on <html> while the pointer is idle; src/app/wall.css hides the cursor on every element under it. */
export const IDLE_CURSOR_ATTRIBUTE = 'data-idle-cursor';

/**
 * Hides the pointer after a while without movement, so it does not sit over a card on a wall screen.
 * An attribute and a global rule rather than an inline cursor on <html>: buttons, links and hoverable rows
 * set their own cursor, which would win over an inherited one.
 */
export function useIdleCursor(isActive: boolean) {
  useEffect(() => {
    if (!isActive) return;
    const root = document.documentElement;
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      root.removeAttribute(IDLE_CURSOR_ATTRIBUTE);
      clearTimeout(timer);
      timer = setTimeout(() => root.setAttribute(IDLE_CURSOR_ATTRIBUTE, ''), IDLE_CURSOR_MS);
    };
    wake();
    window.addEventListener('pointermove', wake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      root.removeAttribute(IDLE_CURSOR_ATTRIBUTE);
    };
  }, [isActive]);
}
