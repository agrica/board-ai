'use client';

import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';
import type { FeedbackT } from '@/lib/board/schema';

export type Ack = FeedbackT;

const clock = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** "14:05", in the viewer's time zone. */
export const ackTime = (at: string) => clock.format(new Date(at));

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
  if (!onAck || isWall) {
    return ack ? (
      <Text type="supporting" color="secondary" textWrap="nowrap">
        {`Acquittée à ${ackTime(ack.at)}`}
      </Text>
    ) : null;
  }
  const press = () => {
    setHasFailed(false);
    const result = onAck();
    if (result instanceof Promise) void result.then((ok) => setHasFailed(!ok));
  };
  const done = ack ? `Acquittée à ${ackTime(ack.at)}` : null;
  return (
    // No gap while the status region is empty, so the button lines up with its neighbours.
    <HStack gap={hasFailed && !ack ? 2 : 0} align="center" wrap="wrap">
      <Button size="sm" variant="ghost" label={done ? `${done} : ${what}` : `Acquitter : ${what}`} isDisabled={done !== null} onClick={done ? undefined : press}>
        {done ?? 'Acquitter'}
      </Button>
      {/* Present before any failure, so screen readers announce the message when it appears. */}
      <HStack role="status">
        {hasFailed && !ack ? (
          <Text type="supporting" color="secondary">
            Acquittement non enregistré, réessayez.
          </Text>
        ) : null}
      </HStack>
    </HStack>
  );
}
