import type { StatusDotVariant } from '@astryxdesign/core/StatusDot';
import type { StatusT, ToneT } from '@/lib/board/schema';

export const STATUS_DOT: Record<StatusT, StatusDotVariant> = {
  ok: 'success',
  warning: 'warning',
  error: 'error',
  info: 'accent',
  unknown: 'neutral',
};

export const STATUS_LABEL: Record<StatusT, string> = {
  ok: 'OK',
  warning: 'Attention',
  error: 'Erreur',
  info: 'Info',
  unknown: 'Inconnu',
};

export const TONE_DOT: Record<ToneT, StatusDotVariant> = {
  neutral: 'neutral',
  info: 'accent',
  success: 'success',
  warning: 'warning',
  error: 'error',
};

export const TONE_LABEL: Record<ToneT, string> = {
  neutral: 'Information',
  info: 'Information',
  success: 'Tout va bien',
  warning: 'À surveiller',
  error: 'Problème',
};

/** Series colors from the theme's categorical data palette. */
export const SERIES_COLORS = ['blue', 'orange', 'purple', 'green', 'pink', 'cyan', 'red', 'teal', 'brown', 'indigo'].map(
  (c) => `var(--color-data-categorical-${c})`,
);

export const HEIGHT = { sm: 180, md: 260, lg: 380 } as const;
export const SCROLL_HEIGHT = { sm: 220, md: 340, lg: 520 } as const;

const numberFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
const percentFormat = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 1 });

const compactFormat = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });

export const formatNumber = (v: number) => numberFormat.format(v);
export const formatCompact = (v: number) => compactFormat.format(v);
export const formatPercent = (v: number) => percentFormat.format(v);

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2})?/.test(value) && !Number.isNaN(Date.parse(value));
}
