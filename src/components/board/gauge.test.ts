import { describe, expect, it } from 'vitest';
import { gaugeStatus } from './gauge';

describe('gaugeStatus', () => {
  const thresholds = [
    { at: 10, status: 'ok' as const },
    { at: 70, status: 'warning' as const },
    { at: 90, status: 'error' as const },
  ];

  it.each([
    [5, undefined],
    [10, 'ok'],
    [69.9, 'ok'],
    [70, 'warning'],
    [150, 'error'],
  ])('gives %s the status %s', (value, status) => {
    expect(gaugeStatus({ label: 'x', value, thresholds })).toBe(status);
  });

  it('has no status without thresholds', () => {
    expect(gaugeStatus({ label: 'x', value: 50 })).toBeUndefined();
  });
});
