import { DEFAULT_LOCALE, isLocale, type Locale } from './messages';

/**
 * The page language: ?lang= when it names a supported locale, else French. The browser's
 * Accept-Language is deliberately not read: card bodies are written in French, and an English frame
 * around them would give screen readers the wrong pronunciation rules for most of the page.
 */
export function resolveLocale({ lang }: { lang?: string | string[] | null }): Locale {
  const asked = (Array.isArray(lang) ? lang[0] : lang)?.trim().toLowerCase();
  return isLocale(asked) ? asked : DEFAULT_LOCALE;
}
