'use client';

import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/Layout';
import { renderToString } from 'katex';
import { createElement, memo, type ReactNode } from 'react';
import { useMessages } from '@/lib/i18n/react';

/**
 * Formulas come from the model, so KaTeX runs with trust off (no \href, \url, \html*), never throws,
 * and is capped so a pathological macro cannot freeze the page. MathML output needs no stylesheet:
 * browsers lay it out natively.
 */
const KATEX_OPTIONS = {
  output: 'mathml',
  throwOnError: false,
  trust: false,
  strict: 'ignore',
  maxSize: 20,
  maxExpand: 500,
} as const;

/**
 * KaTeX returns markup; instead of injecting it with innerHTML, it is rebuilt as React elements from an allowlist,
 * so even a KaTeX bug could not smuggle a link, a script or an event handler into the page.
 */
const ELEMENT = /^(math|semantics|annotation|mrow|mi|mn|mo|ms|mtext|mspace|msup|msub|msubsup|mfrac|msqrt|mroot|mstyle|mpadded|mphantom|menclose|mover|munder|munderover|mtable|mtr|mtd|mlabeledtr|mmultiscripts|mprescripts|none|merror)$/;
const ATTRIBUTE = /^(xmlns|display|encoding|mathvariant|mathcolor|mathbackground|stretchy|fence|separator|lspace|rspace|width|height|depth|voffset|minsize|maxsize|symmetric|largeop|movablelimits|accent|accentunder|linethickness|notation|scriptlevel|displaystyle|columnalign|rowalign|columnspacing|rowspacing|columnlines|rowlines|frame|framespacing|equalrows|equalcolumns|side|align|form|bevelled)$/;

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return ENTITY[code.toLowerCase()] ?? whole;
  });
}

type Node = { tag: string; attrs: Record<string, string>; children: (Node | string)[] };
const TOKEN = /<\/([a-z-]+)\s*>|<([a-z-]+)((?:\s+[a-z-]+="[^"]*")*)\s*(\/?)>|([^<]+)/gi;

/** Parses KaTeX's well-formed output; anything unexpected (a stray "<") ends the parse with what was built. */
export function parseMarkup(markup: string): (Node | string)[] {
  const root: Node = { tag: '#root', attrs: {}, children: [] };
  const stack: Node[] = [root];
  for (const m of markup.matchAll(TOKEN)) {
    const [, close, open, rawAttrs, selfClose, text] = m;
    const top = stack.at(-1)!;
    if (text !== undefined) top.children.push(decode(text));
    else if (close !== undefined) {
      if (stack.length > 1 && top.tag === close.toLowerCase()) stack.pop();
    } else if (open !== undefined) {
      const attrs: Record<string, string> = {};
      for (const a of (rawAttrs ?? '').matchAll(/([a-z-]+)="([^"]*)"/gi)) attrs[a[1]!.toLowerCase()] = decode(a[2]!);
      const node: Node = { tag: open.toLowerCase(), attrs, children: [] };
      top.children.push(node);
      if (!selfClose) stack.push(node);
    }
  }
  return root.children;
}

function toReact(node: Node | string, key: number): ReactNode {
  if (typeof node === 'string') return node;
  const children = node.children.map(toReact);
  // KaTeX wraps its math in a span: keep only what is inside, the math element carries the semantics.
  if (!ELEMENT.test(node.tag)) return node.tag === 'span' ? children : null;
  const props: Record<string, string | number> = { key };
  for (const [name, value] of Object.entries(node.attrs)) if (ATTRIBUTE.test(name)) props[name] = value;
  return createElement(node.tag, props, ...children);
}

export type MathResult = { ok: true; node: ReactNode } | { ok: false; error: string };

export function renderMath(latex: string, display: 'inline' | 'block'): MathResult {
  const markup = renderToString(latex, { ...KATEX_OPTIONS, displayMode: display === 'block' });
  const nodes = parseMarkup(markup);
  const first = nodes[0];
  // With throwOnError off, a syntax error comes back as a span titled with the message instead of math.
  if (typeof first === 'object' && first.attrs.class === 'katex-error') return { ok: false, error: first.attrs.title ?? '' };
  return { ok: true, node: nodes.map(toReact) };
}

/** Renderer for Markdown's components.math: a broken formula falls back to its source, never to an error box. */
export const MarkdownMath = memo(function MarkdownMath({ value, display }: { value: string; display: 'inline' | 'block' }) {
  const result = renderMath(value, display);
  if (result.ok) return <>{result.node}</>;
  return (
    <Text type="code" color="secondary">
      {display === 'block' ? `$$${value}$$` : `$${value}$`}
    </Text>
  );
});

export function MathBody({ latex, caption }: { latex: string; caption?: string }) {
  const t = useMessages().card;
  const result = renderMath(latex, 'block');
  return (
    <VStack gap={2} align="center">
      {result.ok ? (
        <Text type="large" display="block">{result.node}</Text>
      ) : (
        <VStack gap={1}>
          <Text type="code">{latex}</Text>
          <Text type="supporting" color="secondary">
            {result.error ? t.mathInvalidWith(result.error.replace(/^ParseError: KaTeX parse error: /, '')) : t.mathInvalid}
          </Text>
        </VStack>
      )}
      {caption ? <Text type="supporting" color="secondary">{caption}</Text> : null}
    </VStack>
  );
}
