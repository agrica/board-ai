'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import type { FeedbackT } from '@/lib/board/schema';
import { ACTION_HEADERS } from './action-headers';

/** Card-level acknowledgements (contract C2): stored by the server outside the board, streamed as "feedback". */
export type Ack = FeedbackT;

export { ACTION_HEADERS };

export const sameAck = (a: Pick<Ack, 'card' | 'item'>, b: Pick<Ack, 'card' | 'item'>) => a.card === b.card && (a.item ?? null) === (b.item ?? null);

export function isAckList(value: unknown): value is Ack[] {
  return (
    Array.isArray(value) &&
    value.every((ack) => typeof ack === 'object' && ack !== null && typeof ack.card === 'string' && ack.kind === 'ack' && typeof ack.at === 'string')
  );
}

export async function postAck(board: string, card: string, item?: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/boards/${encodeURIComponent(board)}/feedback`, {
      method: 'POST',
      headers: ACTION_HEADERS,
      body: JSON.stringify(item === undefined ? { card, kind: 'ack' } : { card, item, kind: 'ack' }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** The server's list, plus acks just clicked that it has not echoed yet. */
export function mergeAcks(server: Ack[], optimistic: Ack[]): Ack[] {
  return [...server, ...optimistic.filter((ack) => !server.some((known) => sameAck(known, ack)))];
}

export function groupAcks(acks: Ack[]): Map<string, Ack[]> {
  const byCard = new Map<string, Ack[]>();
  for (const ack of acks) byCard.set(ack.card, [...(byCard.get(ack.card) ?? []), ack]);
  return byCard;
}

const NO_ACKS: Ack[] = [];

/** Acknowledges a card (no item) or one of its items; resolves whether the server recorded it. */
export type AckHandler = (item?: string) => Promise<boolean>;

/**
 * Acks per card with optimistic updates: a click shows "Acquittée" at once and is rolled back if the POST fails.
 * Handlers are cached per card so a memoized CardView is not re-rendered by a fresh callback on every push.
 */
export function useAcks(board: string, server: Ack[]) {
  const [optimistic, setOptimistic] = useState<Ack[]>([]);
  const acks = useMemo(() => mergeAcks(server, optimistic), [server, optimistic]);
  const byCard = useMemo(() => groupAcks(acks), [acks]);
  const handlers = useRef(new Map<string, AckHandler>());

  const handlerFor = useCallback(
    (card: string) => {
      let handler = handlers.current.get(card);
      if (!handler) {
        handler = async (item?: string) => {
          const ack: Ack = { card, ...(item === undefined ? {} : { item }), kind: 'ack', at: new Date().toISOString() };
          setOptimistic((current) => [...current, ack]);
          const ok = await postAck(board, card, item);
          // On success the copy stays until the server's "feedback" event lists the ack (mergeAcks then hides it),
          // so the mark does not blink off between the response and the event. A failure is rolled back and
          // reported to the control, which tells the user.
          if (!ok) setOptimistic((current) => current.filter((pending) => pending !== ack));
          return ok;
        };
        handlers.current.set(card, handler);
      }
      return handler;
    },
    [board],
  );

  const acksFor = useCallback((card: string) => byCard.get(card) ?? NO_ACKS, [byCard]);
  return { acks, acksFor, handlerFor };
}
