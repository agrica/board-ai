'use client';

import { useEffect, useRef, useState } from 'react';
import type { BoardT } from '@/lib/board/schema';
import { applyPatch, type BoardPatch } from '@/lib/board/diff';
import type { Live } from './live';

/** First retry delay once the browser has given up on the stream; doubled on each failure. */
export const RETRY_BASE_MS = 1_000;
export const RETRY_MAX_MS = 30_000;
/**
 * Past this many failed reopenings in a row the server is likely gone for good: stop and ask for a reload.
 * A wall screen has nobody to reload it, so it keeps retrying at the capped delay instead.
 */
export const MAX_RETRIES = 8;

export function retryDelay(failures: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures - 1));
}

const parse = <T,>(event: Event) => JSON.parse((event as MessageEvent<string>).data) as T;

/**
 * Follows a board's stream: full snapshots ("board") and incremental changes ("patch").
 * A patch that does not follow the board shown means events were missed, so the stream is reopened
 * to get a fresh snapshot. EventSource retries network errors itself but gives up for good on a
 * bad response (readyState CLOSED, e.g. while the dev server restarts): those are retried here
 * with a capped exponential backoff. Coming back online or to a visible tab retries a dead stream at once,
 * since the server may have come back while the backoff, or the given-up state, was waiting.
 */
export function useBoardStream(id: string, initial: BoardT | null, initialFailure: string | null, isWall = false) {
  const [board, setBoard] = useState<BoardT | null>(initial);
  const [failure, setFailure] = useState<string | null>(initialFailure);
  const [live, setLive] = useState<Live>('connecting');
  // Handlers need the board as of the last event, not as of the last render.
  const current = useRef(board);

  useEffect(() => {
    let source: EventSource;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;

    const show = (next: BoardT | null) => {
      current.current = next;
      setBoard(next);
    };

    const connect = () => {
      source = new EventSource(`/api/boards/${id}/stream`);
      source.addEventListener('open', () => {
        failures = 0;
        setLive('live');
      });
      source.addEventListener('error', () => {
        if (source.readyState !== EventSource.CLOSED) {
          setLive('offline');
          return;
        }
        failures += 1;
        if (failures > MAX_RETRIES && !isWall) {
          setLive('closed');
          return;
        }
        setLive('offline');
        timer = setTimeout(connect, retryDelay(failures));
      });
      source.addEventListener('board', (event) => {
        show(parse<BoardT | null>(event));
        setFailure(null);
        setLive('live');
      });
      source.addEventListener('patch', (event) => {
        const next = applyPatch(current.current, parse<BoardPatch>(event));
        if (next) {
          show(next);
          setFailure(null);
          return;
        }
        source.close();
        connect();
      });
      source.addEventListener('failure', (event) => {
        setFailure(parse<{ message: string }>(event).message);
      });
    };

    const revive = () => {
      // A stream the browser is still retrying, or one that works, is left alone.
      if (document.visibilityState === 'hidden' || source.readyState !== EventSource.CLOSED) return;
      clearTimeout(timer);
      failures = 0;
      setLive('connecting');
      connect();
    };

    connect();
    window.addEventListener('online', revive);
    document.addEventListener('visibilitychange', revive);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', revive);
      document.removeEventListener('visibilitychange', revive);
      source.close();
    };
  }, [id, isWall]);

  return { board, failure, live };
}
