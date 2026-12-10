import type { z } from 'zod';
import { isSingleSeries } from '@/lib/board/chart-shapes';
import type { ChartContent } from '@/lib/board/schema';
import { formatNumber } from './status';

type Chart = z.infer<typeof ChartContent>;
type Row = Chart['data'][number];

/** Above this many rows a line or area chart is thinned: a card is a few hundred pixels wide, more points only cost time. */
export const DOWNSAMPLE_THRESHOLD = 300;

/**
 * Largest-Triangle-Three-Buckets: indices of `threshold` points of `ys` that keep the visual shape of the curve.
 * The first and last points are always kept; null values (gaps) never win a bucket.
 */
export function lttb(ys: readonly (number | null)[], threshold: number): number[] {
  const n = ys.length;
  if (threshold >= n || threshold < 3) return Array.from({ length: n }, (_, i) => i);
  const out = [0];
  const bucket = (n - 2) / (threshold - 2);
  let a = 0;
  for (let i = 0; i < threshold - 2; i++) {
    // Average of the next bucket: the third corner of the triangles compared in this one.
    const nextStart = Math.floor((i + 1) * bucket) + 1;
    const nextEnd = Math.min(Math.floor((i + 2) * bucket) + 1, n);
    let avgX = 0;
    let avgY = 0;
    let count = 0;
    for (let j = nextStart; j < nextEnd; j++) {
      const y = ys[j];
      if (y === null || y === undefined) continue;
      avgX += j;
      avgY += y;
      count++;
    }
    if (count) {
      avgX /= count;
      avgY /= count;
    } else {
      avgX = nextStart;
      avgY = ys[a] ?? 0;
    }
    const start = Math.floor(i * bucket) + 1;
    const end = Math.floor((i + 1) * bucket) + 1;
    const ay = ys[a] ?? 0;
    let best = -1;
    let bestArea = -1;
    for (let j = start; j < end; j++) {
      const y = ys[j];
      if (y === null || y === undefined) continue;
      const area = Math.abs((a - avgX) * (y - ay) - (a - j) * (avgY - ay));
      if (area > bestArea) {
        bestArea = area;
        best = j;
      }
    }
    if (best === -1) best = start;
    out.push(best);
    a = best;
  }
  out.push(n - 1);
  return out;
}

const num = (v: Row[string] | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Rows kept for drawing: the union of each series' LTTB picks plus each series' minimum and maximum, so a spike
 * is never smoothed away and every series stays aligned on the same x values. Small data is returned as is.
 */
export function downsampleRows(data: readonly Row[], keys: readonly string[], threshold = DOWNSAMPLE_THRESHOLD): Row[] {
  if (data.length <= threshold) return data as Row[];
  const keep = new Set<number>();
  // Each series gets an equal share, so the union stays near the threshold however many series there are.
  const share = Math.max(3, Math.floor(threshold / Math.max(1, keys.length)));
  for (const key of keys) {
    const ys = data.map((row) => num(row[key]));
    for (const i of lttb(ys, share)) keep.add(i);
    let min = -1;
    let max = -1;
    ys.forEach((y, i) => {
      if (y === null) return;
      if (min === -1 || y < ys[min]!) min = i;
      if (max === -1 || y > ys[max]!) max = i;
    });
    if (min !== -1) keep.add(min);
    if (max !== -1) keep.add(max);
  }
  return [...keep].toSorted((a, b) => a - b).map((i) => data[i]!);
}

/** A window of the full data, as row indices (inclusive); null means all of it. */
export type RowRange = { start: number; end: number } | null;

/** The rows a window keeps; an end past the data (rows removed by a patch) is clamped. */
export function windowRows(data: readonly Row[], range: RowRange): readonly Row[] {
  if (!range) return data;
  const end = Math.min(range.end, data.length - 1);
  return data.slice(Math.max(0, Math.min(range.start, end)), end + 1);
}

/**
 * The window a range slider over `overview` (rows picked from `data`, in order) selects, in rows of the full data;
 * null when it spans all of them, undefined when the indices do not name overview rows.
 */
export function rangeFromOverview(data: readonly Row[], overview: readonly Row[], startIndex: number | undefined, endIndex: number | undefined): RowRange | undefined {
  const start = startIndex === undefined ? -1 : data.indexOf(overview[startIndex]!);
  const end = endIndex === undefined ? -1 : data.indexOf(overview[endIndex]!);
  if (start < 0 || end < 0 || end < start) return undefined;
  return start === 0 && end === data.length - 1 ? null : { start, end };
}

/** Where the slider's ends sit on the overview for a window of the full data. */
export function overviewIndices(data: readonly Row[], overview: readonly Row[], range: RowRange): { startIndex: number; endIndex: number } {
  if (!range) return { startIndex: 0, endIndex: Math.max(0, overview.length - 1) };
  const position = new Map(data.map((row, i) => [row, i]));
  const at = (row: Row) => position.get(row) ?? -1;
  const startIndex = Math.max(0, overview.findIndex((row) => at(row) >= range.start));
  const endIndex = Math.max(startIndex, overview.findLastIndex((row) => at(row) <= range.end));
  return { startIndex, endIndex };
}

const KIND_LABEL: Record<Chart['kind'], string> = {
  line: 'courbes',
  area: 'aires',
  bar: 'barres',
  composed: 'barres et courbes',
  scatter: 'nuage de points',
  radar: 'radar',
  radialBar: 'barres radiales',
  pie: 'secteurs',
  funnel: 'entonnoir',
  treemap: 'carte proportionnelle',
  sunburst: 'anneaux hiérarchiques',
  sankey: 'flux',
};
const ITEMS = 12;

/**
 * What a sighted reader gets from the chart, as text for screen readers: per series its minimum, maximum and
 * last value (for a pie, each slice). Computed on the full data, not the thinned one.
 */
export function chartSummary(content: Chart): string {
  const { kind, x, series, data, unit } = content;
  const fmt = (v: number) => `${formatNumber(v)}${unit ? ` ${unit}` : ''}`;
  if (data.length === 0) return `Graphique en ${KIND_LABEL[kind]} sans données.`;
  const more = data.length > ITEMS ? '…' : '';
  const shown = (v: Row[string] | undefined) => (num(v) === null ? '—' : fmt(num(v)!));
  if (kind === 'sankey') {
    const key = series[0]!.key;
    const flows = data.slice(0, ITEMS).map((row) => `${String(row[x] ?? '?')} → ${String(row[content.targetKey ?? ''] ?? '?')} ${shown(row[key])}`);
    return `Graphique de flux, ${data.length} flux : ${flows.join(', ')}${more}.`;
  }
  if (isSingleSeries(kind)) {
    const key = series[0]!.key;
    const items = data.slice(0, ITEMS).map((row) => `${String(row[x] ?? '?')} ${shown(row[key])}`);
    return `Graphique en ${KIND_LABEL[kind]}, ${data.length} éléments : ${items.join(', ')}${more}.`;
  }
  const parts = series.map((s) => {
    const ys = data.map((row) => num(row[s.key])).filter((v): v is number => v !== null);
    const name = s.label ?? s.key;
    if (ys.length === 0) return `${name} : aucune valeur`;
    return `${name} : min ${fmt(Math.min(...ys))}, max ${fmt(Math.max(...ys))}, dernière valeur ${fmt(ys.at(-1)!)}`;
  });
  const first = data[0]![x];
  const last = data.at(-1)![x];
  return `Graphique en ${KIND_LABEL[kind]}, ${data.length} points de ${String(first ?? '?')} à ${String(last ?? '?')}. ${parts.join(' ; ')}.`;
}
