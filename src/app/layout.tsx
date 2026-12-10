import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { resolveLocale } from '@/lib/i18n/locale';
import { messagesFor } from '@/lib/i18n/messages';
import { parseThemeMode, THEME_COOKIE, themeAttribute } from '@/lib/theme';
import { THEME_COLORS } from './theme-colors';
import './globals.css';
import './wall.css';
import { Providers } from './providers';

/**
 * French unless a page asks otherwise with ?lang=: the card bodies Claude writes are French, so following the
 * browser's Accept-Language would mix an English frame with French cards and give screen readers the wrong
 * pronunciation rules for most of the page. Reading the headers keeps every page rendered per request (see below).
 */
async function requestLocale() {
  await headers();
  return resolveLocale({});
}

export async function generateMetadata(): Promise<Metadata> {
  const { app } = messagesFor(await requestLocale());
  return { title: app.name, description: app.description, applicationName: app.name };
}

/** The installed window's title bar follows the system color scheme, in the Astryx surface colors (see theme-colors.ts). */
export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: THEME_COLORS.light },
    { media: '(prefers-color-scheme: dark)', color: THEME_COLORS.dark },
  ],
};

// Reading the request headers makes every page render per request, which gives every page, the 404
// included, the per-request CSP nonce that src/proxy.ts sets.
export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await requestLocale();
  // The color mode chosen in the top bar, rendered on the server so a dark page never flashes light.
  const themeMode = parseThemeMode((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang={locale} data-theme={themeAttribute(themeMode)}>
      <body>
        <Providers locale={locale} themeMode={themeMode}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
