'use client';

import type { BoardT } from '@/lib/board/schema';

/**
 * The last board received, per id, kept in IndexedDB so a page served from the service worker cache while the
 * server is down still shows the latest data it saw (the cached HTML only holds the board as of its own load).
 * Everything here is best effort: a browser without IndexedDB, or refusing it (private mode, quota), just has no
 * offline copy.
 */

const DB = 'board-ai';
const STORE = 'boards';
const VERSION = 1;

export type CachedBoard = { board: BoardT; at: string };

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB, VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.addEventListener('upgradeneeded', () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    });
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () => resolve(null));
  });
}

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) {
          resolve(undefined);
          return;
        }
        try {
          const request = action(db.transaction(STORE, mode).objectStore(STORE));
          request.addEventListener('success', () => resolve(request.result));
          request.addEventListener('error', () => resolve(undefined));
        } catch {
          resolve(undefined);
        } finally {
          db.close();
        }
      }),
  );
}

export async function saveBoard(board: BoardT, at = new Date().toISOString()): Promise<void> {
  await run('readwrite', (store) => store.put({ board, at } satisfies CachedBoard, board.id));
}

export async function loadBoard(id: string): Promise<CachedBoard | null> {
  const value = await run<unknown>('readonly', (store) => store.get(id));
  // Whatever is stored came from this app, but an older build may have written another shape.
  if (typeof value !== 'object' || value === null) return null;
  const { board, at } = value as Partial<CachedBoard>;
  return board && typeof board === 'object' && board.id === id && typeof at === 'string' ? { board, at } : null;
}
