import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';

type Store = typeof import('@/lib/board/store');
const HISTORY = Symbol.for('board-ai.history');
const g = globalThis as typeof globalThis & { __boardStore?: unknown; __boardMcp?: unknown; [HISTORY]?: unknown };

/**
 * A store bound to its own empty temp folder, with fresh module state:
 * each test starts from nothing and never touches ./data.
 * `dir` is the boards folder; the history database sits beside it, as it does by default.
 */
export async function freshStore(): Promise<{ dir: string; historyDb: string; store: Store; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), 'board-ai-test-'));
  const dir = path.join(root, 'boards');
  const historyDb = path.join(root, 'history.sqlite');
  await mkdir(dir);
  vi.stubEnv('BOARD_DATA_DIR', dir);
  vi.stubEnv('BOARD_HISTORY_DB', historyDb);
  delete g.__boardStore;
  delete g.__boardMcp;
  delete g[HISTORY];
  vi.resetModules();
  const store = await import('@/lib/board/store');
  return {
    dir,
    historyDb,
    store,
    cleanup: async () => {
      await store.disposeStore();
      delete g.__boardStore;
      delete g.__boardMcp;
      delete g[HISTORY];
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}
