// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveIndicator } from '@/components/board/live';
import { LocaleProvider, useLocale, useMessages } from './react';

afterEach(() => {
  cleanup();
  document.documentElement.lang = '';
});

function Probe() {
  return <p>{`${useLocale()} ${useMessages().board.all}`}</p>;
}

describe('LocaleProvider', () => {
  it('defaults to French without a provider', () => {
    render(<Probe />);
    expect(screen.getByText('fr Tous')).toBeTruthy();
  });

  it('switches our strings and leaves <html lang> to the server at the root', () => {
    document.documentElement.lang = 'fr';
    render(
      <LocaleProvider locale="en">
        <Probe />
        <LiveIndicator live="live" />
      </LocaleProvider>,
    );
    expect(screen.getByText('en All')).toBeTruthy();
    expect(screen.getAllByText('Live').length).toBeGreaterThan(0);
    expect(document.documentElement.lang).toBe('fr');
  });

  it('lets a page override the layout and corrects <html lang>', () => {
    render(
      <LocaleProvider locale="fr">
        <LocaleProvider locale="en">
          <Probe />
        </LocaleProvider>
      </LocaleProvider>,
    );
    expect(screen.getByText('en All')).toBeTruthy();
    expect(document.documentElement.lang).toBe('en');
  });
});
