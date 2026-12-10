// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ThemeMenu, ThemeModeProvider, useThemeMode } from './theme-mode';

function Probe() {
  return <output>{useThemeMode().mode}</output>;
}

function Switcher() {
  const { setMode } = useThemeMode();
  return (
    <>
      <button onClick={() => setMode('dark')}>dark</button>
      <button onClick={() => setMode('system')}>system</button>
      <Probe />
    </>
  );
}

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.theme;
  document.cookie = 'board-theme=; Path=/; Max-Age=0';
});

describe('ThemeModeProvider', () => {
  it('starts from the mode the server read and hands it to the render function', () => {
    render(<ThemeModeProvider initial="dark">{(mode) => <p>{mode}</p>}</ThemeModeProvider>);
    expect(screen.getByText('dark')).toBeTruthy();
  });

  it('applies a choice to <html data-theme> and the cookie, and clears both for the system mode', () => {
    render(<ThemeModeProvider initial="system">{() => <Switcher />}</ThemeModeProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'dark' }));
    expect(screen.getByText('dark', { selector: 'output' })).toBeTruthy();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.cookie).toContain('board-theme=dark');
    fireEvent.click(screen.getByRole('button', { name: 'system' }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
    expect(document.cookie).not.toContain('board-theme=dark');
  });
});

describe('ThemeMenu', () => {
  it('names the current mode on its button', () => {
    render(<ThemeModeProvider initial="light">{() => <ThemeMenu />}</ThemeModeProvider>);
    expect(screen.getByRole('button', { name: /Thème : Clair/ })).toBeTruthy();
  });

  it('switches the mode from the menu', async () => {
    render(<ThemeModeProvider initial="light">{() => <><ThemeMenu /><Probe /></>}</ThemeModeProvider>);
    fireEvent.click(screen.getByRole('button', { name: /Thème : Clair/ }));
    fireEvent.click(await screen.findByText('Sombre'));
    expect(screen.getByText('dark', { selector: 'output' })).toBeTruthy();
  });
});
