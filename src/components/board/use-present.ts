'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { BoardT, CardT } from '@/lib/board/schema';
import { ID_PATTERN } from '@/lib/board/schema-plain';

/** Presentation mode (?present=1): one section per slide, full screen, driven by the keyboard or by Claude. */

export type Slide = { id: string; title: string; description?: string; cards: CardT[] };

/** The slide id of cards outside any section; not a valid board id, so it never collides with a section. */
export const LOOSE_SLIDE = '_loose';

/**
 * Slides in board order: the cards outside sections first, then every section that has cards. An empty section
 * would be a slide saying there is nothing to see.
 */
export function presentSlides(board: BoardT | null, cards: CardT[] = board?.cards ?? []): Slide[] {
  if (!board) return [];
  const slides: Slide[] = [];
  const loose = cards.filter((card) => !card.section);
  if (loose.length > 0) slides.push({ id: LOOSE_SLIDE, title: board.title, cards: loose });
  for (const section of board.sections) {
    const inSection = cards.filter((card) => card.section === section.id);
    if (inSection.length > 0) slides.push({ id: section.id, title: section.title, description: section.description, cards: inSection });
  }
  return slides;
}

export type Present = { section?: string; follow: boolean };

/** board.present as pushed by Claude, read structurally so older boards (and malformed values) mean "not driven". */
export function readPresent(board: BoardT | null): Present {
  const present = (board as { present?: unknown } | null)?.present;
  if (typeof present !== 'object' || present === null) return { follow: false };
  const { section, follow } = present as { section?: unknown; follow?: unknown };
  return { section: typeof section === 'string' && ID_PATTERN.test(section) ? section : undefined, follow: follow === true };
}

/** &step= is 1-based for people; the index is 0-based and clamped to the slides there are. */
export function readStep(step: string | undefined, count: number): number {
  const n = Number.parseInt(step ?? '', 10);
  if (!Number.isFinite(n) || count === 0) return 0;
  return Math.min(count - 1, Math.max(0, n - 1));
}

export function writeStep(search: string, index: number): string {
  const params = new URLSearchParams(search);
  params.set('step', String(index + 1));
  return `?${params.toString()}`;
}

/**
 * Runs a state update inside a View Transition (a cross-fade by default) when the browser has the API and the user
 * has not asked for reduced motion; otherwise applies it at once. flushSync makes React commit inside the callback,
 * which is when the browser takes the "after" snapshot.
 */
export function withTransition(update: () => void) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  if (reduced || typeof document.startViewTransition !== 'function') {
    update();
    return;
  }
  document.startViewTransition(() => flushSync(update));
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * Widgets that own Space or the arrow keys themselves (a button activates on Space, a tree or tab strip moves with
 * the arrows). Some of them, Astryx's tree among others, preventDefault without stopping propagation, so the slide
 * would move as well as the widget.
 */
const ARROW_WIDGETS = '[role=tree], [role=treeitem], [role=tablist], [role=tab], [role=radiogroup], [role=radio], [role=listbox], [role=menu], [role=menuitem], [role=slider], [role=toolbar]';
/** Buttons and links only own Space: the arrows still change slide after the user clicked "Suivant". */
const SPACE_WIDGETS = `button, a[href], [role=button], [role=switch], [role=checkbox], ${ARROW_WIDGETS}`;

const ownsKey = (target: EventTarget | null, key: string) =>
  target instanceof Element && target.closest(key === ' ' ? SPACE_WIDGETS : ARROW_WIDGETS) !== null;

export function usePresentation({ slides, isActive, initialStep, present }: { slides: Slide[]; isActive: boolean; initialStep?: string; present: Present }) {
  const [index, setIndex] = useState(() => readStep(initialStep, slides.length));
  // Claude drives the slides only until the user takes over; "Suivre Claude" hands control back.
  const [isFollowing, setIsFollowing] = useState(true);
  const count = slides.length;
  const shown = Math.min(index, Math.max(0, count - 1));
  const latest = useRef(shown);
  useEffect(() => {
    latest.current = shown;
  }, [shown]);

  const show = useCallback((next: number) => {
    if (next === latest.current) return;
    withTransition(() => setIndex(next));
    const { pathname, search, hash } = window.location;
    window.history.replaceState(null, '', `${pathname}${writeStep(search, next)}${hash}`);
  }, []);

  const go = useCallback(
    (delta: number) => {
      if (count === 0) return;
      setIsFollowing(false);
      show(Math.min(count - 1, Math.max(0, latest.current + delta)));
    },
    [count, show],
  );

  const followed = present.follow && isFollowing ? slides.findIndex((slide) => slide.id === present.section) : -1;
  useEffect(() => {
    if (!isActive || followed < 0) return;
    // Deferred: flushSync may not run while React is committing the board push that moved the slide.
    queueMicrotask(() => show(followed));
  }, [isActive, followed, show]);

  useEffect(() => {
    if (!isActive) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || isTyping(event.target) || ownsKey(event.target, event.key)) return;
      if (['ArrowRight', 'PageDown', ' '].includes(event.key)) go(1);
      else if (['ArrowLeft', 'PageUp'].includes(event.key)) go(-1);
      else if (event.key === 'Home') go(-count);
      else if (event.key === 'End') go(count);
      else return;
      // Space and the arrows would otherwise scroll the page under the slide.
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isActive, go, count]);

  return {
    index: shown,
    count,
    slide: slides[shown],
    next: () => go(1),
    previous: () => go(-1),
    /** True while Claude drives the slides but the user has taken over. */
    canFollow: present.follow && !isFollowing,
    follow: () => setIsFollowing(true),
  };
}
