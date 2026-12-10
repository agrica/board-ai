'use client';

import { useCallback, useEffect, useState } from 'react';
import { writeTab } from './groups';

/** How long a wall screen shows each tab of a group before the next: nobody is there to click them. */
export const WALL_TAB_MS = 20_000;

/**
 * The selected tab of every group, kept in the URL (?tab.<group>=<card>) so a view can be bookmarked or shared
 * with the same tabs open. replaceState, not a navigation: switching tabs needs no server round trip.
 */
export function useTabs(initial: Record<string, string> = {}) {
  const [tabs, setTabs] = useState(initial);
  const select = useCallback((group: string, card: string) => {
    setTabs((current) => (current[group] === card ? current : { ...current, [group]: card }));
    const { pathname, search, hash } = window.location;
    window.history.replaceState(null, '', `${pathname}${writeTab(search, group, card)}${hash}`);
  }, []);
  return { tabs, select };
}

/** A counter that goes up every `ms` while active, undefined otherwise: drives the tab rotation of a wall screen. */
export function useTick(isActive: boolean, ms: number): number | undefined {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!isActive) return;
    const timer = setInterval(() => setTick((t) => t + 1), ms);
    return () => clearInterval(timer);
  }, [isActive, ms]);
  return isActive ? tick : undefined;
}
