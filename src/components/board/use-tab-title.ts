'use client';

import { useEffect, useRef } from 'react';

/**
 * "(n) Title · Board AI", where n counts cards needing attention, so a pinned tab still tells
 * something is wrong. A leading "• " marks changes that arrived while the tab was hidden,
 * until the user looks at it again.
 */
export function tabTitle(title: string, problems: number, hasUnseen: boolean): string {
  return `${hasUnseen ? '• ' : ''}${problems > 0 ? `(${problems}) ` : ''}${title} · Board AI`;
}

/** `change` is a value that changes only when the board really does (its version), not on a resent snapshot. */
export function useTabTitle(title: string, problems: number, change: unknown) {
  // Refs, not state: the document title is the only thing that shows the mark, so nothing re-renders.
  const lastChange = useRef(change);
  const hasUnseen = useRef(false);
  const latest = useRef({ title, problems });

  useEffect(() => {
    latest.current = { title, problems };
    if (lastChange.current !== change) {
      lastChange.current = change;
      if (document.visibilityState === 'hidden') hasUnseen.current = true;
    }
    document.title = tabTitle(title, problems, hasUnseen.current);
  }, [title, problems, change]);

  useEffect(() => {
    const seen = () => {
      if (document.visibilityState !== 'visible' || !hasUnseen.current) return;
      hasUnseen.current = false;
      document.title = tabTitle(latest.current.title, latest.current.problems, false);
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);
}
