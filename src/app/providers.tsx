'use client';

import Link from 'next/link';
import { type ReactNode, useEffect } from 'react';
import { LinkProvider } from '@astryxdesign/core/Link';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import { registerServiceWorker } from '@/components/board/register-sw';
import { ThemeModeProvider } from '@/components/board/theme-mode';
import type { Locale } from '@/lib/i18n/messages';
import { LocaleProvider } from '@/lib/i18n/react';
import type { ThemeMode } from '@/lib/theme';

export function Providers({ locale, themeMode, children }: { locale: Locale; themeMode: ThemeMode; children: ReactNode }) {
  // Once per page load: the worker serves the app shell offline (see public/sw.js).
  useEffect(() => void registerServiceWorker(), []);
  return (
    <LocaleProvider locale={locale}>
      <ThemeModeProvider initial={themeMode}>
        {(mode) => (
          <Theme theme={neutralTheme} mode={mode}>
            <LinkProvider component={Link}>{children}</LinkProvider>
          </Theme>
        )}
      </ThemeModeProvider>
    </LocaleProvider>
  );
}
