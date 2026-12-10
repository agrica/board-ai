import { describe, expect, it } from 'vitest';
import { formatCompact, formatNumber, formatPercent, isIsoDate, SERIES_COLORS, STATUS_DOT } from './status';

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
});
