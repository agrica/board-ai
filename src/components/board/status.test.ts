import { describe, expect, it } from 'vitest';
import { messagesFor } from '@/lib/i18n/messages';
import { formatCompact, formatDuration, formatNumber, formatPercent, isIsoDate, markColor, SERIES_COLORS, STATUS_DOT } from './status';

const NNBSP = '\u{202f}';
const NBSP = '\u{a0}';

describe('status helpers', () => {
  it('formats numbers the French way', () => {
    expect(formatNumber(1234.5)).toBe(`1${NNBSP}234,5`);
    expect(formatPercent(0.425)).toBe(`42,5${NBSP}%`);
    expect(formatCompact(1_234_567)).toBe(`1,2${NBSP}M`);
    expect(formatCompact(950)).toBe('950');
  });

  it('recognises ISO dates only', () => {
    expect(isIsoDate('2026-12-10T08:00:00Z')).toBe(true);
    expect(isIsoDate('2026-12-10')).toBe(true);
    expect(isIsoDate('J-3')).toBe(false);
    expect(isIsoDate('2026-13-45')).toBe(false);
  });

  it('maps every status to a dot and draws series from theme tokens', () => {
    expect(Object.keys(STATUS_DOT).toSorted()).toEqual(['error', 'info', 'ok', 'unknown', 'warning']);
    expect(SERIES_COLORS[0]).toBe('var(--color-data-categorical-blue)');
  });

  it('formats a coarse duration', () => {
    expect([-5, 42, 60, 3599, 3600, 86_399, 86_400 * 3].map((s) => formatDuration(s))).toEqual(['0 s', '42 s', '1 min', '59 min', '1 h', '23 h', '3 j']);
    expect(formatDuration(86_400 * 3, messagesFor('en').card.duration)).toBe('3 d');
  });

  it('maps a mark color to the palette or a status token', () => {
    expect(markColor(undefined)).toBe(SERIES_COLORS[0]);
    expect(markColor(11)).toBe(SERIES_COLORS[1]);
    expect(markColor('warning')).toBe('var(--color-text-warning)');
  });
});
