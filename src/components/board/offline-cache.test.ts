// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { BoardT } from '@/lib/board/schema';
import { installFakeIndexedDB } from '@/test/fake-indexed-db';
import { loadBoard, saveBoard } from './offline-cache';

const board: BoardT = { id: 'main', title: 'Projet', columns: 12, sections: [], cards: [], createdAt: 'x', updatedAt: 'x', version: 2 };

describe('offline cache', () => {
  it('keeps the last board per id with the time it was received', async () => {
    installFakeIndexedDB();
    expect(await loadBoard('main')).toBeNull();
    await saveBoard(board, '2026-12-10T08:00:00Z');
    await saveBoard({ ...board, version: 3 }, '2026-12-10T09:00:00Z');
    expect(await loadBoard('main')).toEqual({ board: { ...board, version: 3 }, at: '2026-12-10T09:00:00Z' });
    expect(await loadBoard('other')).toBeNull();
  });

  it('ignores a record of another shape, as an older build might have written', async () => {
    const { databases } = installFakeIndexedDB();
    await saveBoard(board);
    databases.get('board-ai')?.get('boards')?.set('main', { board: { ...board, id: 'other' }, at: 'x' });
    expect(await loadBoard('main')).toBeNull();
    databases.get('board-ai')?.get('boards')?.set('main', 'garbage');
    expect(await loadBoard('main')).toBeNull();
    databases.get('board-ai')?.get('boards')?.set('main', { board, at: 3 });
    expect(await loadBoard('main')).toBeNull();
  });

  it('does nothing without IndexedDB, or when the browser refuses it', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await expect(saveBoard(board)).resolves.toBeUndefined();
    expect(await loadBoard('main')).toBeNull();

    installFakeIndexedDB({ failOpen: true });
    await saveBoard(board);
    expect(await loadBoard('main')).toBeNull();

    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new Error('SecurityError');
      },
    });
    expect(await loadBoard('main')).toBeNull();
  });

  it('survives a store that cannot be opened in a transaction', async () => {
    const { indexedDB } = installFakeIndexedDB();
    indexedDB.open.mockImplementationOnce(() => {
      const request = new EventTarget() as EventTarget & { result: unknown };
      request.result = {
        objectStoreNames: { contains: () => true },
        transaction: () => {
          throw new Error('InvalidStateError');
        },
        close: () => {},
      };
      queueMicrotask(() => request.dispatchEvent(new Event('success')));
      return request as never;
    });
    expect(await loadBoard('main')).toBeNull();
  });
});
