import { LOCALE_TAGS, type Locale } from './messages';

/**
 * Number and date formatters for a locale. Intl formatters are costly to build and renderers call
 * them for every cell, so each locale's set is built once and reused.
 */
export interface Formatters {
  number: Intl.NumberFormat;
  percent: Intl.NumberFormat;
  compact: Intl.NumberFormat;
  /** "14:05" */
  time: Intl.DateTimeFormat;
  /** "09/12" */
  dayMonth: Intl.DateTimeFormat;
  /** "9 déc." */
  shortDay: Intl.DateTimeFormat;
  /** "9 déc. 2026, 14:05" */
  full: Intl.DateTimeFormat;
}

const cache = new Map<Locale, Formatters>();

export function formatters(locale: Locale): Formatters {
  let set = cache.get(locale);
  if (!set) {
    const tag = LOCALE_TAGS[locale];
    set = {
      number: new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }),
      percent: new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: 1 }),
      compact: new Intl.NumberFormat(tag, { notation: 'compact', maximumFractionDigits: 1 }),
      time: new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit' }),
      dayMonth: new Intl.DateTimeFormat(tag, { day: '2-digit', month: '2-digit' }),
      shortDay: new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'short' }),
      full: new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short' }),
    };
    cache.set(locale, set);
  }
  return set;
}

/** "14:05" for today, "09/12 14:05" before: the day matters once a span crosses midnight. */
export function formatSince(iso: string, now = new Date(), locale: Locale = 'fr'): string {
  const at = new Date(iso);
  const f = formatters(locale);
  const time = f.time.format(at);
  return at.toDateString() === now.toDateString() ? time : `${f.dayMonth.format(at)} ${time}`;
}
