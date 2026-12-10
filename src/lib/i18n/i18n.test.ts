import { describe, expect, it } from 'vitest';
import { compactRelativeFormat, FUTURE_SKEW_MS, formatSince, formatters, hasWordedNarrowRelative, notAhead } from './format';
import { resolveLocale } from './locale';
import { DEFAULT_LOCALE, isLocale, LOCALES, MESSAGES, messagesFor } from './messages';

/** Every leaf path of a catalogue with the kind of value it holds, to compare locales' shapes. */
function shape(value: unknown, prefix = ''): string[] {
  if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([k, v]) => shape(v, prefix ? `${prefix}.${k}` : k));
  return [`${prefix}:${typeof value}`];
}

describe('message catalogues', () => {
  it('give every locale the same keys, with functions where French has one', () => {
    const french = shape(MESSAGES.fr).toSorted();
    expect(LOCALES.map((locale) => shape(MESSAGES[locale]).toSorted())).toEqual(LOCALES.map(() => french));
  });

  it('leave no string empty', () => {
    const leaves = (value: unknown): unknown[] => (typeof value === 'object' && value !== null ? Object.values(value).flatMap(leaves) : [value]);
    const strings = LOCALES.flatMap((locale) => leaves(MESSAGES[locale])).filter((leaf): leaf is string => typeof leaf === 'string');
    expect(strings.filter((s) => s.trim() === '')).toEqual([]);
  });

  it('fill in every parameter', () => {
    const calls = (value: unknown): string[] =>
      typeof value === 'function' ? [String((value as (arg: never) => string)(7 as never))] : typeof value === 'object' && value !== null ? Object.values(value).flatMap(calls) : [];
    for (const locale of LOCALES) {
      const texts = calls(MESSAGES[locale]);
      expect(texts.length).toBeGreaterThan(0);
      expect(texts.filter((text) => !text.includes('7'))).toEqual([]);
    }
  });

  it('agree in number', () => {
    expect(messagesFor('fr').board.hidden(1)).toBe('1 carte masquée');
    expect(messagesFor('fr').board.hidden(3)).toBe('3 cartes masquées');
    expect(messagesFor('en').board.hidden(1)).toBe('1 card hidden');
    expect(messagesFor('en').board.hidden(2)).toBe('2 cards hidden');
    expect(messagesFor('fr').home.cardCount(2)).toBe('2 cartes');
    expect(messagesFor('en').home.cardCount(1)).toBe('1 card');
    expect(messagesFor('en').board.missing('x')).toBe('The board "x" does not exist yet');
    expect(messagesFor('fr').board.problemsCount(4)).toBe('Problèmes (4)');
  });

  it('recognize only supported locales', () => {
    expect(isLocale('fr')).toBe(true);
    expect(isLocale('en')).toBe(true);
    expect(isLocale('de')).toBe(false);
    expect(isLocale(undefined)).toBe(false);
    expect(DEFAULT_LOCALE).toBe('fr');
  });
});

describe('resolveLocale', () => {
  it('takes ?lang when it names a supported locale, else French', () => {
    expect(resolveLocale({ lang: 'en' })).toBe('en');
    expect(resolveLocale({ lang: [' EN ', 'fr'] })).toBe('en');
    expect(resolveLocale({ lang: 'de' })).toBe('fr');
    expect(resolveLocale({})).toBe('fr');
    expect(resolveLocale({ lang: null })).toBe('fr');
  });
});

describe('formatters', () => {
  it('format numbers in the locale and are built once', () => {
    expect(formatters('fr').number.format(1234.5).replace(/\s/g, ' ')).toBe('1 234,5');
    expect(formatters('en').number.format(1234.5)).toBe('1,234.5');
    expect(formatters('en').percent.format(0.425)).toBe('42.5%');
    expect(formatters('en').compact.format(12_300)).toBe('12.3K');
    expect(formatters('fr')).toBe(formatters('fr'));
  });

  it('show the time for today and the day before that', () => {
    const now = new Date(2026, 11, 10, 15, 0);
    expect(formatSince(new Date(2026, 11, 10, 14, 5).toISOString(), now)).toBe('14:05');
    expect(formatSince(new Date(2026, 11, 9, 14, 5).toISOString(), now)).toBe('09/12 14:05');
    expect(formatSince(new Date(2026, 11, 9, 14, 5).toISOString(), now, 'en')).toBe('12/09 02:05 PM');
    expect(formatters('en').shortDay.format(now)).toBe('Dec 10');
    expect(formatters('fr').full.format(now)).toContain('2026');
  });
});

describe('relative stamps', () => {
  it('keeps the narrow form where it is worded, the long one where CLDR prints a bare sign', () => {
    // French narrow is "-13 h" / "+3 min": shown in a card footer it read as a negative duration.
    expect(new Intl.RelativeTimeFormat('fr-FR', { style: 'narrow' }).format(-13, 'hour')).toBe('-13 h');
    expect(hasWordedNarrowRelative('fr')).toBe(false);
    expect(compactRelativeFormat('fr')).toBe('relative');
    expect(hasWordedNarrowRelative('en')).toBe(true);
    expect(compactRelativeFormat('en')).toBe('relative_short');
  });

  it('reads a stamp slightly ahead of the clock as now, and leaves past or far-future ones alone', () => {
    const now = Date.parse('2026-12-10T10:00:00.000Z');
    expect(notAhead('2026-12-10T10:02:00.000Z', now)).toBe('2026-12-10T10:00:00.000Z');
    expect(notAhead(new Date(now + FUTURE_SKEW_MS).toISOString(), now)).toBe('2026-12-10T10:00:00.000Z');
    expect(notAhead('2026-12-10T09:00:00.000Z', now)).toBe('2026-12-10T09:00:00.000Z');
    expect(notAhead('2026-12-10T12:00:00.000Z', now)).toBe('2026-12-10T12:00:00.000Z');
    expect(notAhead('pas une date', now)).toBe('pas une date');
  });
});
