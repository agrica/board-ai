// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/lib/i18n/messages';
import { LocaleProvider } from '@/lib/i18n/react';
import { CardView } from './card-view';
import { firstSeen, RelativeTime } from './relative-time';

const NOW = '2026-12-10T21:00:00.000Z';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function serverHtml(now: string): string {
  vi.useFakeTimers({ now: new Date(now) });
  return renderToString(<RelativeTime value="2026-12-10T21:02:00.000Z" isCompact />);
}

function shown(value: string, locale: Locale, isCompact = true): string {
  vi.useFakeTimers({ now: new Date(NOW) });
  const { container } = render(
    <LocaleProvider locale={locale}>
      <RelativeTime value={value} isCompact={isCompact} />
    </LocaleProvider>,
  );
  act(() => vi.advanceTimersByTime(0));
  const text = container.querySelector('time')?.textContent ?? '';
  cleanup();
  return text;
}

describe('RelativeTime', () => {
  it('never prints a bare sign in French: the past reads "il y a"', () => {
    // A card footer used to show "-13 h" and a header "-57 min": French CLDR narrow forms.
    expect(shown('2026-12-10T08:00:00.000Z', 'fr')).toBe('il y a 13 heures');
    expect(shown('2026-12-10T20:03:00.000Z', 'fr')).toBe('il y a 57 minutes');
    expect(shown('2026-12-10T20:03:00.000Z', 'fr', false)).toBe('il y a 57 minutes');
  });

  it('keeps the compact English form, which says "ago"', () => {
    expect(shown('2026-12-10T08:00:00.000Z', 'en')).toBe('13h ago');
    expect(shown('2026-12-10T20:03:00.000Z', 'en')).toBe('57m ago');
    expect(shown('2026-12-10T20:03:00.000Z', 'en', false)).toBe('57 minutes ago');
  });

  it('reads a stamp a little ahead of the viewer clock as just now, then counts up from there', () => {
    expect(shown('2026-12-10T21:02:00.000Z', 'fr')).toBe('maintenant');
    expect(shown('2026-12-10T21:02:00.000Z', 'en')).toBe('now');
    vi.useFakeTimers({ now: new Date(NOW) });
    const { container } = render(
      <LocaleProvider locale="fr">
        <RelativeTime value="2026-12-10T21:02:00.000Z" isCompact />
      </LocaleProvider>,
    );
    act(() => vi.advanceTimersByTime(3 * 60_000));
    expect(container.querySelector('time')?.textContent).toBe('il y a 3 minutes');
  });

  it('says "dans" for a genuinely future instant, with no plus sign', () => {
    expect(shown('2026-12-11T00:00:00.000Z', 'fr')).toBe('dans 3 heures');
  });

  it('renders the same markup on the server whatever the clock', () => {
    expect(serverHtml(NOW)).toBe(serverHtml('2027-01-01T00:00:00.000Z'));
  });
});

describe('firstSeen', () => {
  it('answers the first reading for a stamp, then forgets the oldest past its limit', () => {
    expect(firstSeen('seen-a', () => 1)).toBe(1);
    expect(firstSeen('seen-a', () => 2)).toBe(1);
    for (let i = 0; i < 1_000; i++) firstSeen(`seen-${i}`, () => 3);
    expect(firstSeen('seen-a', () => 4)).toBe(4);
  });
});

describe('card footer stamp', () => {
  it.each([
    ['fr', 'il y a 13 heures'],
    ['en', '13h ago'],
  ] as const)('reads as the past in %s', (locale, text) => {
    vi.useFakeTimers({ now: new Date(NOW) });
    const { container } = render(
      <LocaleProvider locale={locale}>
        <CardView card={{ id: 'k', title: 'KPI', updatedAt: '2026-12-10T08:00:00.000Z', content: { type: 'kpi', value: 1 } }} />
      </LocaleProvider>,
    );
    act(() => vi.advanceTimersByTime(0));
    const stamps = [...container.querySelectorAll('time')].map((el) => el.textContent ?? '');
    expect(stamps).toContain(text);
    // No stamp starts with a sign (ASCII or the minus sign).
    expect(stamps.filter((s) => /^[-+−]/.test(s))).toEqual([]);
  });
});
