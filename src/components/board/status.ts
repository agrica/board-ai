import type { StatusDotVariant } from '@astryxdesign/core/StatusDot';
import type { StatusT, ToneT } from '@/lib/board/schema';
import { formatters } from '@/lib/i18n/format';
import { type Messages, messagesFor } from '@/lib/i18n/messages';

/*
 * The French labels and formatters below serve the static exports (export-html, export-svg), which stay in French.
 * Renderers read the page language instead: useMessages().card.status / .tone and useFormatters().
 */
const FR = messagesFor('fr');
const FR_FORMAT = formatters('fr');

export const STATUS_DOT: Record<StatusT, StatusDotVariant> = {
  ok: 'success',
  warning: 'warning',
  error: 'error',
  info: 'accent',
  unknown: 'neutral',
};

export const STATUS_LABEL: Record<StatusT, string> = FR.card.status;

export const TONE_DOT: Record<ToneT, StatusDotVariant> = {
  neutral: 'neutral',
  info: 'accent',
  success: 'success',
  warning: 'warning',
  error: 'error',
};

export const TONE_LABEL: Record<ToneT, string> = FR.card.tone;

/** Series colors from the theme's categorical data palette. */
export const SERIES_COLORS = ['blue', 'orange', 'purple', 'green', 'pink', 'cyan', 'red', 'teal', 'brown', 'indigo'].map(
  (c) => `var(--color-data-categorical-${c})`,
);

/** Status colors for drawn marks (gauges, figures), from the theme's semantic text colors. */
export const STATUS_COLOR: Record<StatusT, string> = {
  ok: 'var(--color-text-success)',
  warning: 'var(--color-text-warning)',
  error: 'var(--color-text-error)',
  info: 'var(--color-text-info)',
  unknown: 'var(--color-text-secondary)',
};

/** A drawn mark's color: a series palette index or a status, so a figure follows the theme in light and dark. */
export function markColor(color: number | StatusT | undefined): string {
  if (color === undefined) return SERIES_COLORS[0]!;
  return typeof color === 'number' ? SERIES_COLORS[color % SERIES_COLORS.length]! : STATUS_COLOR[color];
}

/** "12 s", "5 min", "3 h", "2 j" (units of the given locale's messages): a coarse age, enough to say how stale a card is. */
export function formatDuration(seconds: number, units: Messages['card']['duration'] = FR.card.duration): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} ${units.second}`;
  if (s < 3600) return `${Math.floor(s / 60)} ${units.minute}`;
  if (s < 86_400) return `${Math.floor(s / 3600)} ${units.hour}`;
  return `${Math.floor(s / 86_400)} ${units.day}`;
}

export const HEIGHT = { sm: 180, md: 260, lg: 380 } as const;
export const SCROLL_HEIGHT = { sm: 220, md: 340, lg: 520 } as const;

/** French number formats, for the static exports; renderers use useFormatters(). */
export const formatNumber = (v: number) => FR_FORMAT.number.format(v);
export const formatCompact = (v: number) => FR_FORMAT.compact.format(v);
export const formatPercent = (v: number) => FR_FORMAT.percent.format(v);

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2})?/.test(value) && !Number.isNaN(Date.parse(value));
}
