'use client';

import { useEffect, useRef, useState } from 'react';
import type { BoardT } from '@/lib/board/schema';
import { applyPatch, type BoardPatch } from '@/lib/board/diff';
import type { Live } from './live';
import { loadBoard, saveBoard } from './offline-cache';
import { type Ack, isAckList } from './use-feedback';

/** First retry delay once the browser has given up on the stream; doubled on each failure. */
export const RETRY_BASE_MS = 1_000;
export const RETRY_MAX_MS = 30_000;
/**
 * Past this many failed reopenings in a row the server is likely gone for good: stop and ask for a reload.
 * A wall screen has nobody to reload it, so it keeps retrying at the capped delay instead.
 */
export const MAX_RETRIES = 8;

/** Saving every push of a busy board to IndexedDB is wasted work: only the latest within this window is kept. */
export const SAVE_DELAY_MS = 1_000;

export function retryDelay(failures: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures - 1));
}

const NO_ACKS: Ack[] = [];

const parse = <T,>(event: Event) => JSON.parse((event as MessageEvent<string>).data) as T;

/**
 * Follows a board's stream: full snapshots ("board") and incremental changes ("patch").
 * A patch that does not follow the board shown means events were missed, so the stream is reopened
 * to get a fresh snapshot. EventSource retries network errors itself but gives up for good on a
 * bad response (readyState CLOSED, e.g. while the dev server restarts): those are retried here
 * with a capped exponential backoff. Coming back online or to a visible tab retries a dead stream at once,
 * since the server may have come back while the backoff, or the given-up state, was waiting.
 *
 * With `pauseWhenHidden` (a desktop wallpaper, paused while an app is fullscreen) the stream is closed whenever the
 * page is hidden and reopened, with a fresh snapshot, once it is visible again.
 *
 * It also carries the card acknowledgements ("feedback", the full list each time), and keeps the last board seen
 * in IndexedDB: a page opened while the server is down shows that copy. `offlineSince` dates the outage.
 */
export function useBoardStream(id: string, initial: BoardT | null, initialFailure: string | null, isWall = false, pauseWhenHidden = false) {
  const [board, setBoard] = useState<BoardT | null>(initial);
  const [failure, setFailure] = useState<string | null>(initialFailure);
  const [live, setLive] = useState<Live>('connecting');
  const [acks, setAcks] = useState<Ack[]>(NO_ACKS);
  const [offlineSince, setOfflineSince] = useState<string>();
  // Handlers need the board as of the last event, not as of the last render.
  const current = useRef(board);

  useEffect(() => {
    let source: EventSource;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let hasEvent = false;

    const show = (next: BoardT | null) => {
      hasEvent = true;
      current.current = next;
      setBoard(next);
      clearTimeout(saveTimer);
      saveTimer = undefined;
      if (next)
        saveTimer = setTimeout(() => {
          saveTimer = undefined;
          void saveBoard(next);
        }, SAVE_DELAY_MS);
    };
    // The first failure after a working stream dates the outage; later retries keep that date.
    const dropped = () => setOfflineSince((since) => since ?? new Date().toISOString());

    // The offline copy only stands in until the server answers, and only when it is newer than what the page has
    // (the server-rendered board, possibly from the service worker's cached HTML).
    void loadBoard(id).then((cached) => {
      if (!cached || hasEvent || (current.current && current.current.version >= cached.board.version)) return;
      current.current = cached.board;
      setBoard(cached.board);
      // Offline since the copy was received at the latest: nothing newer reached this browser.
      setOfflineSince((since) => (since === undefined || cached.at < since ? cached.at : since));
    });

    const connect = () => {
      source = new EventSource(`/api/boards/${id}/stream`);
      source.addEventListener('open', () => {
        failures = 0;
        setLive('live');
        setOfflineSince(undefined);
      });
      source.addEventListener('error', () => {
        dropped();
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
      source.addEventListener('feedback', (event) => {
        const list: unknown = parse(event);
        if (isAckList(list)) setAcks(list);
      });
      source.addEventListener('failure', (event) => {
        setFailure(parse<{ message: string }>(event).message);
      });
    };

    const revive = () => {
      if (document.visibilityState === 'hidden') {
        // Closed, not left to the browser: a suspended page can wake up holding a connection that died meanwhile.
        if (pauseWhenHidden) {
          clearTimeout(timer);
          source.close();
        }
        return;
      }
      // A stream the browser is still retrying, or one that works, is left alone.
      if (source.readyState !== EventSource.CLOSED) return;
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
      clearTimeout(saveTimer);
      // Leaving within the save delay still keeps the latest board for the next offline visit.
      if (saveTimer !== undefined && current.current) void saveBoard(current.current);
      window.removeEventListener('online', revive);
      document.removeEventListener('visibilitychange', revive);
      source.close();
    };
  }, [id, isWall, pauseWhenHidden]);

  return { board, failure, live, acks, offlineSince };
}
