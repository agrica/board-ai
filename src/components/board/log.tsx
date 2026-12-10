'use client';

import { HStack, VStack } from '@astryxdesign/core/Layout';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { z } from 'zod';
import type { LogContent } from '@/lib/board/schema';
import { SCROLL_HEIGHT } from './status';

type Log = z.infer<typeof LogContent>;
type Level = NonNullable<Log['lines'][number]['level']>;

const LEVEL: Record<Level, { label: string; dot: 'neutral' | 'accent' | 'warning' | 'error' }> = {
  debug: { label: 'DÉBOGAGE', dot: 'neutral' },
  info: { label: 'INFO', dot: 'accent' },
  warn: { label: 'ATTENTION', dot: 'warning' },
  error: { label: 'ERREUR', dot: 'error' },
};

type Line = Log['lines'][number];

/**
 * Keys from each line's content, numbered among identical lines: a log trimmed with `keep` drops its oldest lines,
 * and index keys would then rewrite every row, which a polite live region reads out again in full.
 */
export function lineKeys(lines: readonly Line[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const base = JSON.stringify([line.time ?? '', line.level ?? '', line.text]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}#${n}`;
  });
}

/** How close to the bottom, in pixels of scroll, still counts as "at the bottom" (rounding and sub-pixel layouts). */
const BOTTOM_SLACK = 8;

export function LogBody({ content, size, label }: { content: Log; size: keyof typeof SCROLL_HEIGHT; label: string }) {
  const ref = useRef<HTMLElement>(null);
  // Starts true so a following log opens on its newest line; the user scrolling up turns it off until they come back down.
  const atBottom = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // After every render, which the card's memo limits to real content changes; a layout effect jumps before paint,
  // so new lines never flash at the old position.
  useLayoutEffect(() => {
    const el = ref.current;
    if (content.follow && el && atBottom.current) el.scrollTop = el.scrollHeight;
  });

  const keys = lineKeys(content.lines);
  return (
    <VStack
      ref={ref}
      isScrollable
      gap={0.5}
      style={{ maxHeight: SCROLL_HEIGHT[size] }}
      tabIndex={0}
      role="log"
      aria-label={label}
      aria-live={content.follow ? 'polite' : 'off'}
      aria-relevant="additions"
    >
      {content.lines.length === 0 ? <Text type="supporting" color="secondary">Aucune ligne pour l'instant.</Text> : null}
      {content.lines.map((line, i) => (
        <HStack key={keys[i]} gap={2} align="start">
          {line.time ? (
            <Text type="code" color="secondary" textWrap="nowrap">
              {line.time}
            </Text>
          ) : null}
          {line.level ? (
            <HStack gap={1} align="center">
              <StatusDot variant={LEVEL[line.level].dot} label={LEVEL[line.level].label} />
              <Text type="code" color={line.level === 'debug' ? 'secondary' : 'primary'} weight={line.level === 'error' || line.level === 'warn' ? 'semibold' : undefined}>
                {LEVEL[line.level].label}
              </Text>
            </HStack>
          ) : null}
          <Text type="code" color={line.level === 'debug' ? 'secondary' : 'primary'} wordBreak="break-word">
            {line.text}
          </Text>
        </HStack>
      ))}
    </VStack>
  );
}
