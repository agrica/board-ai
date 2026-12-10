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

/**
 * A stamp ahead of the viewer's clock by at most this much is clock skew (the board's server and a LAN viewer
 * rarely agree to the second), not a scheduled instant: it reads as "now", never "in 2 min".
 */
export const FUTURE_SKEW_MS = 5 * 60_000;

/**
 * `iso` itself, or `now` when `iso` lies ahead of it by at most FUTURE_SKEW_MS: a just-written stamp from a clock
 * running ahead of the viewer's then shows "just now" and counts up from there. Unparseable or farther-future
 * values are returned untouched.
 */
export function notAhead(iso: string, now: number): string {
  const at = Date.parse(iso);
  return Number.isFinite(at) && at > now && at - now <= FUTURE_SKEW_MS ? new Date(now).toISOString() : iso;
}

const wordedNarrow = new Map<Locale, boolean>();

/**
 * Whether the locale's narrow relative-time form says past or future in words ("13h ago", "vor 13 Std."). CLDR
 * spells French narrow with a bare sign instead ("-13 h", "+3 min"), which reads as a negative duration, so a
 * compact stamp must fall back to the long form there.
 */
export function hasWordedNarrowRelative(locale: Locale): boolean {
  let worded = wordedNarrow.get(locale);
  if (worded === undefined) {
    const f = new Intl.RelativeTimeFormat(LOCALE_TAGS[locale], { style: 'narrow', numeric: 'always' });
    // Digits, spaces and signs (ASCII and the minus sign U+2212) removed: a sign-only form leaves the same unit twice.
    const shape = (n: number) => f.format(n, 'hour').replace(/[\d\s+\-−]/g, '');
    worded = shape(-13) !== shape(13);
    wordedNarrow.set(locale, worded);
  }
  return worded;
}

/** The Astryx Timestamp format for a compact relative stamp: the narrow one unless it would print a sign. */
export function compactRelativeFormat(locale: Locale): 'relative_short' | 'relative' {
  return hasWordedNarrowRelative(locale) ? 'relative_short' : 'relative';
}

/** "14:05" for today, "09/12 14:05" before: the day matters once a span crosses midnight. */
export function formatSince(iso: string, now = new Date(), locale: Locale = 'fr'): string {
  const at = new Date(iso);
  const f = formatters(locale);
  const time = f.time.format(at);
  return at.toDateString() === now.toDateString() ? time : `${f.dayMonth.format(at)} ${time}`;
}
