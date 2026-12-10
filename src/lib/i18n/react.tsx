'use client';

import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import frFR from '@astryxdesign/core/locales/fr-FR.json';
import { createContext, type ReactNode, use, useEffect } from 'react';
import { type Formatters, formatters } from './format';
import { DEFAULT_LOCALE, LOCALE_TAGS, type Locale, type Messages, messagesFor } from './messages';

const LocaleContext = createContext<Locale>(DEFAULT_LOCALE);
/** True under a LocaleProvider: tells a nested one (a page's ?lang=) from the layout's. */
const HasProviderContext = createContext(false);

// Astryx ships English as its built-in default: only the French catalogue needs loading.
const ASTRYX_MESSAGES = { 'fr-FR': frFR };

/**
 * Sets the page language for our strings and for Astryx's own (dates, buttons, empty states). A
 * nested provider (a page given ?lang=) overrides the layout's. The layout renders <html lang="fr">
 * without knowing the page's query, so a nested provider corrects it for screen readers; the outer one leaves it alone (its effect runs after the child's and would undo it).
 */
export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  const isNested = use(HasProviderContext);
  useEffect(() => {
    if (isNested) document.documentElement.lang = locale;
  }, [isNested, locale]);
  return (
    <HasProviderContext value>
      <LocaleContext value={locale}>
        <InternationalizationProvider locale={LOCALE_TAGS[locale]} messages={ASTRYX_MESSAGES}>
          {children}
        </InternationalizationProvider>
      </LocaleContext>
    </HasProviderContext>
  );
}

/** French outside any provider, so components rendered alone (tests, previews) keep the interface language. */
export function useLocale(): Locale {
  return use(LocaleContext);
}

export function useMessages(): Messages {
  return messagesFor(useLocale());
}

/** Number and date formatters of the page language (built once per locale). */
export function useFormatters(): Formatters {
  return formatters(useLocale());
}
