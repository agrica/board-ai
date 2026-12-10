// @vitest-environment happy-dom
// Regression guard for live-patch render cost: a one-card patch must commit once and re-render little more
// than that card, not the whole board (audit: 675 component renders for one changed card).
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardPatch } from '@/lib/board/diff';
import type { BoardT, CardT } from '@/lib/board/schema';
import { FakeEventSource } from '@/test/fake-event-source';
import { BoardView, useStaleClock } from './board-view';

type Fiber = { tag: number; flags: number; type?: unknown; child: Fiber | null; sibling: Fiber | null; alternate: Fiber | null };

// A minimal React DevTools hook, installed before react-dom loads: every commit hands over its fiber tree, and a
// component fiber that carries the PerformedWork flag (1) rendered in that commit.
const renders = vi.hoisted(() => {
  const state = { count: 0, names: [] as string[] };
  const COMPONENT_TAGS = new Set([0, 1, 11, 15]);
  const walk = (fiber: Fiber | null) => {
    for (let node = fiber; node; node = node.sibling) {
      const before = node.alternate;
      if (COMPONENT_TAGS.has(node.tag) && (before === null || (node.flags & 1) === 1)) {
        state.count += 1;
        const type = node.type as { displayName?: string; name?: string } | undefined;
        state.names.push(type?.displayName ?? type?.name ?? '');
      }
      // A subtree React bailed out of keeps the very same child fibers: nothing below rendered.
      if (node.child && (!before || before.child !== node.child)) walk(node.child);
    }
  };
  // oxlint-disable-next-line no-underscore-dangle -- the name React looks for
  (globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    isDisabled: false,
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    checkDCE: () => {},
    onScheduleFiberRoot: () => {},
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
    onCommitFiberRoot: (_id: number, root: { current: Fiber }) => {
      walk(root.current.child);
    },
  };
  return state;
});

const router = vi.hoisted(() => ({ replace: vi.fn<(href: string) => void>() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const at = '2026-12-10T08:00:00Z';
const SECTIONS = 5;
const PER_SECTION = 10;

const card = (i: number, value: number, updatedAt = at): CardT => ({
  id: `c${i}`,
  title: `Carte ${i}`,
  section: `s${i % SECTIONS}`,
  span: 3,
  updatedAt,
  content: { type: 'kpi', value },
});

const board: BoardT = {
  id: 'big',
  title: 'Grand board',
  columns: 12,
  sections: Array.from({ length: SECTIONS }, (_, i) => ({ id: `s${i}`, title: `Section ${i}` })),
  cards: Array.from({ length: SECTIONS * PER_SECTION }, (_, i) => card(i, i)),
  createdAt: at,
  updatedAt: at,
  version: 1,
};

beforeEach(() => {
  FakeEventSource.install();
  window.history.replaceState(null, '', '/b/big');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('live patch render cost', () => {
  it('commits once and re-renders roughly the changed card for a one-card patch', async () => {
    let commits = 0;
    render(
      <Profiler id="board" onRender={() => (commits += 1)}>
        <BoardView id="big" initial={board} initialFailure={null} />
      </Profiler>,
    );
    const source = FakeEventSource.last();
    await act(async () => source.open());
    // Let mount-time effects (stale clock, offline cache, highlights) settle before measuring.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

    const measure = async (version: number, value: number) => {
      commits = 0;
      renders.count = 0;
      renders.names = [];
      const patch: BoardPatch = {
        fromVersion: version,
        version: version + 1,
        updatedAt: `2026-12-10T09:00:${String(version).padStart(2, '0')}Z`,
        upsert: [card(7, value, `2026-12-10T09:00:${String(version).padStart(2, '0')}Z`)],
      };
      await act(async () => source.emit('patch', patch));
      const count = (name: string) => renders.names.filter((n) => n === name).length;
      return { commits, renders: renders.count, cards: count('CardViewImpl'), sections: count('Section') };
    };

    const first = await measure(1, 1000);
    const second = await measure(2, 2000);
    expect(document.body.textContent).toMatch(/Carte 72\D?000/);
    // Before the fix: 2 commits and 467 component renders per one-card patch (every section, grid and card slot,
    // twice); after: 1 commit, 143 renders, most of them the page header and toolbar.
    for (const result of [first, second]) {
      expect(result.commits).toBe(1);
      expect(result.cards).toBe(1);
      expect(result.sections).toBe(1);
      expect(result.renders).toBeLessThan(200);
    }
  });
});

describe('useStaleClock', () => {
  it('keeps its time across a push that turns no card stale, and moves it when one does', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-10T10:00:00Z') });
    const fresh = card(1, 1, '2026-12-10T10:00:00Z');
    const { result, rerender } = renderHook(({ cards }) => useStaleClock(cards), { initialProps: { cards: [fresh] } });
    const first = result.current;
    expect(first).toBe(Date.parse('2026-12-10T10:00:00Z'));

    vi.setSystemTime(Date.parse('2026-12-10T10:05:00Z'));
    rerender({ cards: [card(1, 2, '2026-12-10T10:05:00Z')] });
    expect(result.current).toBe(first);

    // Stale since 10:02, after the time last published: judged against the old time it would still look fresh.
    rerender({ cards: [{ ...card(2, 3, '2026-12-10T10:01:00Z'), staleAfter: 60 }] });
    expect(result.current).toBe(Date.parse('2026-12-10T10:05:00Z'));
  });
});
