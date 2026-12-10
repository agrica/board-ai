import { describe, expect, it } from 'vitest';
import { parseThemeMode, themeAttribute, themeCookie } from './theme';

describe('theme mode', () => {
  it('reads only known modes from the cookie and falls back to the system mode', () => {
    expect(parseThemeMode('dark')).toBe('dark');
    expect(parseThemeMode('light')).toBe('light');
    expect(parseThemeMode('neon')).toBe('system');
    expect(parseThemeMode(undefined)).toBe('system');
  });

  it('sets data-theme only for an explicit choice', () => {
    expect(themeAttribute('dark')).toBe('dark');
    expect(themeAttribute('system')).toBeUndefined();
  });

  it('stores an explicit choice for a year and clears the cookie for the system mode', () => {
    expect(themeCookie('dark')).toBe('board-theme=dark; Path=/; Max-Age=31536000; SameSite=Lax');
    expect(themeCookie('system')).toContain('Max-Age=0');
  });
});
