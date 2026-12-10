import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { vi } from 'vitest';

type Store = typeof import('@/lib/board/store');
const g = globalThis as typeof globalThis & { __boardStore?: unknown; __boardMcp?: unknown };

/**
 * A store bound to its own empty temp folder, with fresh module state:
 * each test starts from nothing and never touches ./data.
 */
export async function freshStore(): Promise<{ dir: string; store: Store; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'board-ai-test-'));
  vi.stubEnv('BOARD_DATA_DIR', dir);
  delete g.__boardStore;
  delete g.__boardMcp;
  vi.resetModules();
  const store = await import('@/lib/board/store');
  return {
    dir,
    store,
    cleanup: async () => {
      await store.disposeStore();
      delete g.__boardStore;
      delete g.__boardMcp;
      await rm(dir, { recursive: true, force: true });
    },
  };
}
