// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shortHash } from '@/lib/board/acks';
import { AckControl, ackTime, findAck } from './ack';

afterEach(cleanup);

const at = '2026-12-10T08:05:00Z';

describe('findAck', () => {
  it('finds the latest acknowledgement of a card or of one item', () => {
    const acks = [
      { card: 'api', kind: 'ack' as const, at: '2026-12-10T08:00:00Z' },
      { card: 'api', kind: 'ack' as const, at },
      { card: 'api', item: 'DB', kind: 'ack' as const, at },
      { card: 'other', kind: 'ack' as const, at },
    ];
    expect(findAck(acks, 'api')?.at).toBe(at);
    expect(findAck(acks, 'api', 'DB')?.item).toBe('DB');
    expect(findAck(acks, 'api', 'Queue')).toBeUndefined();
    expect(findAck(undefined, 'api')).toBeUndefined();
  });
});

describe('shortHash', () => {
  it('is short, stable and spreads close inputs', () => {
    expect(shortHash('boom')).toMatch(/^[0-9a-f]{8}$/);
    expect(shortHash('boom')).toBe(shortHash('boom'));
    expect(shortHash('boom')).not.toBe(shortHash('boon'));
  });
});

describe('AckControl', () => {
  it('shows the time once acknowledged, as text where nobody can press the button', () => {
    render(<AckControl ack={{ card: 'a', kind: 'ack', at }} what="x" />);
    expect(screen.getByText(`Acquittée à ${ackTime(at)}`)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps focus on the same button once acknowledged', () => {
    const onAck = vi.fn<() => void>();
    const { rerender } = render(<AckControl ack={undefined} onAck={onAck} what="API" />);
    const button = screen.getByRole('button', { name: 'Acquitter : API' });
    button.focus();
    fireEvent.click(button);
    rerender(<AckControl ack={{ card: 'a', kind: 'ack', at }} onAck={onAck} what="API" />);
    const done = screen.getByRole('button', { name: `Acquittée à ${ackTime(at)} : API` });
    expect(done).toBe(button);
    expect(document.activeElement).toBe(done);
    expect(done.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(done);
    expect(onAck).toHaveBeenCalledOnce();
  });

  it('says when the acknowledgement was not recorded', async () => {
    const onAck = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<AckControl ack={undefined} onAck={onAck} what="API" />);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Acquitter : API' })));
    const message = screen.getByText('Acquittement non enregistré, réessayez.');
    expect(message.closest('[role="status"]')).not.toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Acquitter : API' })));
    expect(screen.queryByText('Acquittement non enregistré, réessayez.')).toBeNull();
  });

  it('offers a named button, except on a wall or without a handler', () => {
    const onAck = vi.fn<() => void>();
    render(<AckControl ack={undefined} onAck={onAck} what="API" />);
    fireEvent.click(screen.getByRole('button', { name: 'Acquitter : API' }));
    expect(onAck).toHaveBeenCalledOnce();
    cleanup();
    const wall = render(<AckControl ack={undefined} onAck={onAck} isWall what="API" />);
    expect(wall.container.textContent).toBe('');
    cleanup();
    const none = render(<AckControl ack={undefined} what="API" />);
    expect(none.container.textContent).toBe('');
  });
});
