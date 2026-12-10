/**
 * Color mode of the board UI. "system" follows the operating system (the theme stylesheet answers
 * prefers-color-scheme); "light" and "dark" are the user's explicit choice, kept in a cookie so the
 * server renders the right mode on the first paint instead of flashing light then switching.
 */
export const THEME_MODES = ['system', 'light', 'dark'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];
export const THEME_COOKIE = 'board-theme';
/** One year: the choice is a preference, not a session. */
export const THEME_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

export function parseThemeMode(value: unknown): ThemeMode {
  return typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value) ? (value as ThemeMode) : 'system';
}

/** The data-theme attribute the theme stylesheet reads on <html>; none lets the OS decide. */
export function themeAttribute(mode: ThemeMode): 'light' | 'dark' | undefined {
  return mode === 'system' ? undefined : mode;
}

/** Cookie string for document.cookie: readable by the server on every page, never sent to other sites. */
export function themeCookie(mode: ThemeMode): string {
  return mode === 'system'
    ? `${THEME_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
    : `${THEME_COOKIE}=${mode}; Path=/; Max-Age=${THEME_COOKIE_MAX_AGE}; SameSite=Lax`;
}
