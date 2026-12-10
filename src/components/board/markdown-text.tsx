'use client';

import { Markdown } from '@astryxdesign/core/Markdown';
import dynamic from 'next/dynamic';

/** KaTeX is large: it is fetched the first time a text actually holds a formula. */
const MarkdownMath = dynamic(() => import('./math').then((m) => m.MarkdownMath), { loading: () => null });

/** Stable identity: a new object each render would make Markdown rebuild its renderers. */
const WITH_MATH = { math: MarkdownMath };

/** True when the text may hold $…$ math: without a dollar sign there is nothing for KaTeX to do. */
export const mayHoldMath = (text: string) => text.includes('$');

/**
 * Card markdown. Math parsing is switched on only for a text with a "$", so a plain text never loads KaTeX
 * (and a lone dollar in a text without formulas would be shown literally anyway).
 */
export function MarkdownText({ children }: { children: string }) {
  return (
    <Markdown density="compact" headingLevelStart={4} contentWidth="100%" components={mayHoldMath(children) ? WITH_MATH : undefined}>
      {children}
    </Markdown>
  );
}
