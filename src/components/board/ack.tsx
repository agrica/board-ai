'use client';

import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';
import type { FeedbackT } from '@/lib/board/schema';
import { type Formatters, formatters } from '@/lib/i18n/format';
import { useFormatters, useMessages } from '@/lib/i18n/react';

export type Ack = FeedbackT;

/** "14:05", in the viewer's time zone, with the page language's formatters (French by default). */
export const ackTime = (at: string, f: Formatters = formatters('fr')) => f.time.format(new Date(at));

/** The latest acknowledgement of a card (item undefined) or of one of its items. */
export function findAck(acks: readonly Ack[] | undefined, card: string, item?: string): Ack | undefined {
  let found: Ack | undefined;
  for (const ack of acks ?? []) {
    if (ack.card === card && ack.item === item && ack.kind === 'ack' && (!found || ack.at > found.at)) found = ack;
  }
  return found;
}

/**
 * The acknowledge button, or once acknowledged the time it was. On a wall (a display) or without a handler only the
 * acknowledgement shows: nobody can press the button there.
 *
 * Acknowledged, the control stays the same (now disabled) button rather than turning into text: the user who just
 * pressed it keeps keyboard focus on it instead of being dropped to the top of the page, and hears its new label.
 * A handler resolving false (the server did not record it) brings the button back with a message saying so.
 */
export function AckControl({ ack, onAck, isWall, what }: { ack: Ack | undefined; onAck?: () => void | Promise<boolean>; isWall?: boolean; what: string }) {
  const [hasFailed, setHasFailed] = useState(false);
  const t = useMessages().ack;
  const f = useFormatters();
  if (!onAck || isWall) {
    return ack ? (
      <Text type="supporting" color="secondary" textWrap="nowrap">
        {t.done(ackTime(ack.at, f))}
      </Text>
    ) : null;
  }
  const press = () => {
    setHasFailed(false);
    const result = onAck();
    if (result instanceof Promise) void result.then((ok) => setHasFailed(!ok));
  };
  const done = ack ? t.done(ackTime(ack.at, f)) : null;
  return (
    // No gap while the status region is empty, so the button lines up with its neighbours.
    <HStack gap={hasFailed && !ack ? 2 : 0} align="center" wrap="wrap">
      <Button size="sm" variant="ghost" label={done ? t.doneLabel(done, what) : t.actionLabel(what)} isDisabled={done !== null} onClick={done ? undefined : press}>
        {done ?? t.action}
      </Button>
      {/* Present before any failure, so screen readers announce the message when it appears. */}
      <HStack role="status">
        {hasFailed && !ack ? (
          <Text type="supporting" color="secondary">
            {t.failed}
          </Text>
        ) : null}
      </HStack>
    </HStack>
  );
}
