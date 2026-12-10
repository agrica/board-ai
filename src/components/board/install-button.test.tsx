// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstallButton, promptInstall } from './install-button';

afterEach(cleanup);

/** A beforeinstallprompt the browser would fire, answering outcome. */
function offer(outcome: 'accepted' | 'dismissed') {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
  event.prompt = vi.fn<() => Promise<void>>(async () => {});
  event.userChoice = Promise.resolve({ outcome });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

describe('InstallButton', () => {
  it('stays hidden until the browser offers the install', async () => {
    render(<InstallButton />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(await promptInstall()).toBe('unavailable');
  });

  it('opens the browser dialog on click, once', async () => {
    render(<InstallButton />);
    const event = offer('accepted');
    expect(event.defaultPrevented).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: "Installer l'application" })));
    expect(event.prompt).toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('disappears once the app is installed, and reports a refusal', async () => {
    render(<InstallButton />);
    offer('dismissed');
    expect(screen.getByRole('button')).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(screen.queryByRole('button')).toBeNull();
    offer('dismissed');
    expect(await promptInstall()).toBe('dismissed');
  });
});
