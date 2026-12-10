'use client';

import { HStack, VStack } from '@astryxdesign/core/Layout';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import type { LogContent } from '@/lib/board/schema';
import { lineKeys, logItem } from '@/lib/board/acks';
import { AckControl, type Ack, findAck } from './ack';
import { ShowAll, useShowAll } from './show-all';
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

// Line keys and ack items come from the shared acks module: the server forgets an ack by the same key
// the page records it under. Content keys (not indexes) also keep a polite live region from reading
// every row again when a log trimmed with `keep` drops its oldest lines.

/** How close to the bottom, in pixels of scroll, still counts as "at the bottom" (rounding and sub-pixel layouts). */
const BOTTOM_SLACK = 8;

type AckProps = { card?: string; acks?: readonly Ack[]; onAck?: (item?: string) => void | Promise<boolean>; isWall?: boolean };

export function LogBody({ content, size, label, card = '', acks, onAck, isWall }: { content: Log; size: keyof typeof SCROLL_HEIGHT; label: string } & AckProps) {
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

  const allKeys = lineKeys(content.lines);
  const { shown, offset, hidden, showAll } = useShowAll(content.lines, { from: 'end' });
  const keys = offset ? allKeys.slice(offset) : allKeys;
  // Revealing the hidden lines adds up to ~1800 rows at once: a live region would queue every one for reading.
  // The region stays quiet until the next push changes the lines.
  const [quietLines, setQuietLines] = useState<readonly Line[] | null>(null);
  const isQuiet = quietLines === content.lines;
  const revealAll = () => {
    setQuietLines(content.lines);
    showAll();
  };
  return (
    <VStack gap={1}>
      {/* Outside the log region: the button is not part of what the region announces. */}
      <ShowAll hidden={hidden} onShowAll={revealAll} isOlder />
    <VStack
      ref={ref}
      isScrollable
      gap={0.5}
      style={{ maxHeight: SCROLL_HEIGHT[size] }}
      tabIndex={0}
      role="log"
      aria-label={label}
      aria-live={content.follow && !isQuiet ? 'polite' : 'off'}
      aria-relevant="additions"
    >
      {content.lines.length === 0 ? <Text type="supporting" color="secondary">Aucune ligne pour l'instant.</Text> : null}
      {shown.map((line, i) => (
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
          {line.level === 'error' ? (
            <AckControl ack={findAck(acks, card, logItem(keys[i]!))} onAck={onAck ? () => onAck(logItem(keys[i]!)) : undefined} isWall={isWall} what={line.text.slice(0, 80)} />
          ) : null}
        </HStack>
      ))}
    </VStack>
    </VStack>
  );
}
