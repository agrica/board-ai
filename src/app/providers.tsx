'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import { LinkProvider } from '@astryxdesign/core/Link';
import frFR from '@astryxdesign/core/locales/fr-FR.json';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';

export function Providers({ children }: { children: ReactNode }) {
  return (
    <InternationalizationProvider locale="fr-FR" messages={{ 'fr-FR': frFR }}>
      <Theme theme={neutralTheme}>
        <LinkProvider component={Link}>{children}</LinkProvider>
      </Theme>
    </InternationalizationProvider>
  );
}
