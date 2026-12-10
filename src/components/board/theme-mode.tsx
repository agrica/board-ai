'use client';

import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useMessages } from '@/lib/i18n/react';
import { THEME_MODES, themeAttribute, themeCookie, type ThemeMode } from '@/lib/theme';

type ThemeModeState = { mode: ThemeMode; setMode: (mode: ThemeMode) => void };

const ThemeModeContext = createContext<ThemeModeState>({ mode: 'system', setMode: () => {} });

/**
 * Holds the color mode chosen in the top bar. The server already rendered <html data-theme> from the
 * cookie; a change updates the attribute (first-paint styles and the page background), the cookie
 * (next page loads) and the Astryx Theme mode (components) together.
 */
export function ThemeModeProvider({ initial, children }: { initial: ThemeMode; children: (mode: ThemeMode) => ReactNode }) {
  const [mode, setState] = useState(initial);
  const setMode = useCallback((next: ThemeMode) => {
    setState(next);
    const attribute = themeAttribute(next);
    if (attribute) document.documentElement.dataset.theme = attribute;
    else delete document.documentElement.dataset.theme;
    document.cookie = themeCookie(next);
  }, []);
  const value = useMemo(() => ({ mode, setMode }), [mode, setMode]);
  return <ThemeModeContext.Provider value={value}>{children(mode)}</ThemeModeContext.Provider>;
}

export function useThemeMode(): ThemeModeState {
  return useContext(ThemeModeContext);
}

/** "Thème : Sombre" menu of the top bars (board and home); the current mode carries a check mark. */
export function ThemeMenu() {
  const { mode, setMode } = useThemeMode();
  const t = useMessages().theme;
  const items = THEME_MODES.map((m) => ({
    id: m,
    label: t.modes[m],
    description: m === 'system' ? t.systemHint : undefined,
    endContent: m === mode ? '✓' : undefined,
    onClick: () => setMode(m),
  }));
  return <DropdownMenu button={{ label: t.label(t.modes[mode]), variant: 'ghost', size: 'sm' }} items={items} alignment="end" />;
}
