// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTION_HEADERS, type Ack, groupAcks, isAckList, mergeAcks, postAck, sameAck, useAcks } from './use-feedback';

afterEach(cleanup);

const ack = (card: string, item?: string): Ack => ({ card, ...(item === undefined ? {} : { item }), kind: 'ack', at: '2026-12-10T08:00:00Z' });

function stubFetch(impl: () => Promise<Response>) {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(impl);
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('acks', () => {
  it('compares by card and item', () => {
    expect(sameAck(ack('a'), ack('a'))).toBe(true);
    expect(sameAck(ack('a', 'x'), ack('a'))).toBe(false);
    expect(sameAck(ack('a', 'x'), ack('b', 'x'))).toBe(false);
  });

  it('validates the streamed list', () => {
    expect(isAckList([ack('a'), ack('b', 'x')])).toBe(true);
    expect(isAckList([{ card: 'a', kind: 'other', at: 'x' }])).toBe(false);
    expect(isAckList([null])).toBe(false);
    expect(isAckList({})).toBe(false);
  });

  it('merges optimistic acks the server has not echoed yet and groups by card', () => {
    const merged = mergeAcks([ack('a')], [ack('a'), ack('b', 'x')]);
    expect(merged).toEqual([ack('a'), ack('b', 'x')]);
    expect(groupAcks([...merged, ack('b', 'y')]).get('b')).toHaveLength(2);
  });

  it('posts with the action headers, and says whether it worked', async () => {
    const fetch = stubFetch(async () => new Response(null, { status: 204 }));
    expect(await postAck('main', 'cpu', 'disk')).toBe(true);
    expect(fetch).toHaveBeenCalledWith('/api/boards/main/feedback', { method: 'POST', headers: ACTION_HEADERS, body: JSON.stringify({ card: 'cpu', item: 'disk', kind: 'ack' }) });
    await postAck('main', 'cpu');
    expect(fetch.mock.calls[1]?.[1].body).toBe(JSON.stringify({ card: 'cpu', kind: 'ack' }));

    stubFetch(async () => new Response(null, { status: 403 }));
    expect(await postAck('main', 'cpu')).toBe(false);
    stubFetch(() => Promise.reject(new TypeError('offline')));
    expect(await postAck('main', 'cpu')).toBe(false);
  });
});

describe('useAcks', () => {
  it('shows a click at once and rolls it back when the post fails', async () => {
    let answer: ((ok: boolean) => void) | undefined;
    stubFetch(() => new Promise((resolve) => (answer = (ok) => resolve(new Response(null, { status: ok ? 204 : 500 })))));
    const { result } = renderHook(() => useAcks('main', []));
    const handler = result.current.handlerFor('cpu');
    expect(result.current.handlerFor('cpu')).toBe(handler);
    let recorded: Promise<boolean> | undefined;
    act(() => void (recorded = handler('disk')));
    expect(result.current.acksFor('cpu')).toMatchObject([{ card: 'cpu', item: 'disk', kind: 'ack' }]);
    await act(async () => answer?.(false));
    expect(result.current.acksFor('cpu')).toEqual([]);
    // The handler tells the control, which shows the failure.
    await expect(recorded).resolves.toBe(false);
  });

  it('keeps a successful click until the server lists it', async () => {
    stubFetch(async () => new Response(null, { status: 204 }));
    const { result, rerender } = renderHook(({ server }) => useAcks('main', server), { initialProps: { server: [] as Ack[] } });
    await act(async () => result.current.handlerFor('cpu')());
    expect(result.current.acks).toHaveLength(1);
    rerender({ server: [ack('cpu')] });
    expect(result.current.acks).toEqual([ack('cpu')]);
  });
});
