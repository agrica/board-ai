import { describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
vi.mock('@/lib/board/history', () => ({ closeHistory: vi.fn<() => void>(() => void calls.push('history')) }));
vi.mock('@/lib/mirror/server', () => ({ stopMirror: vi.fn<() => Promise<void>>(async () => void calls.push('mirror')) }));
vi.mock('@/lib/sources/runner', () => ({
  stopSources: vi.fn<() => Promise<void>>(async () => {
    calls.push('sources');
    throw new Error('a source failed to stop');
  }),
}));

const { registerShutdown, shutdownApp } = await import('./shutdown');

describe('app shutdown hooks', () => {
  it('registers one hook for the launcher, under the symbol it reads', () => {
    registerShutdown();
    registerShutdown();
    const hooks = (globalThis as Record<symbol, unknown>)[Symbol.for('board-ai.shutdown')] as Map<string, unknown>;
    expect([...hooks.keys()]).toEqual(['board']);
    expect(hooks.get('board')).toBe(shutdownApp);
  });

  it('stops the runner and the mirror, then closes the history even when one of them fails', async () => {
    calls.length = 0;
    await shutdownApp();
    expect(calls.slice(0, 2).toSorted()).toEqual(['mirror', 'sources']);
    expect(calls[2]).toBe('history');
  });
});
