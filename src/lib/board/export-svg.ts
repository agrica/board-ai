import countries from '@/components/board/geo-countries.json';
import { projectLat } from '@/components/board/geo';
import { formatCompact, markColor, SERIES_COLORS, STATUS_COLOR } from '@/components/board/status';
import { figureBounds, type CardT } from './schema';
import { isCartesian } from './chart-shapes';
import { esc } from './html-text';

/**
 * Static SVG drawings for the frozen exports. recharts only draws in a browser (it measures its
 * container) and React cannot render on the server in a route handler, so charts, sparklines,
 * gauges and figures are drawn here with plain SVG and the same theme colors as the live board.
 * Interactions (tooltips, series toggles, zoom) have no static equivalent: the data table that
 * follows each chart in the export carries the exact values.
 */

type Content<T extends CardT['content']['type']> = Extract<CardT['content'], { type: T }>;

const W = 640;
const H = 260;
const PAD = { top: 12, right: 12, bottom: 28, left: 48 };
const FONT = 11;
const n2 = (v: number) => (Math.round(v * 10) / 10).toString();

/** A round tick step for a range, about target ticks. */
export function niceStep(range: number, target = 5): number {
  if (!(range > 0)) return 1;
  const raw = range / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The y range of a chart: yDomain when given, else the data (with 0 for bars and areas), stacked when asked. */
export function chartDomain(c: Content<'chart'>, keys: string[]): [number, number] {
  if (c.yDomain) return c.yDomain;
  let lo = c.kind === 'line' ? Infinity : 0;
  let hi = -Infinity;
  for (const row of c.data) {
    if (c.stacked && c.kind !== 'line') {
      let pos = 0;
      let neg = 0;
      for (const k of keys) {
        const v = num(row[k]) ?? 0;
        if (v >= 0) pos += v;
        else neg += v;
      }
      hi = Math.max(hi, pos);
      lo = Math.min(lo, neg);
    } else {
      for (const k of keys) {
        const v = num(row[k]);
        if (v === null) continue;
        hi = Math.max(hi, v);
        lo = Math.min(lo, v);
      }
    }
  }
  for (const a of c.annotations ?? []) {
    if (a.axis !== 'y') continue;
    for (const v of a.kind === 'line' ? [a.value] : [a.from, a.to]) {
      if (typeof v === 'number') {
        hi = Math.max(hi, v);
        lo = Math.min(lo, v);
      }
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (lo === hi) return [lo - 1, hi + 1];
  return [lo, hi];
}

function legend(items: { label: string; color: string; extra?: string }[]): string {
  return (
    '<ul class="legend">' +
    items.map((i) => '<li><svg class="swatch" viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="2" fill="' + i.color + '"/></svg>' + esc(i.label) + (i.extra ? ' <small>' + esc(i.extra) + '</small>' : '') + '</li>').join('') +
    '</ul>'
  );
}

function pie(c: Content<'chart'>, label: string): string {
  const key = c.series[0]!.key;
  const slices = c.data.map((row, i) => ({ name: String(row[c.x] ?? ''), value: Math.max(0, num(row[key]) ?? 0), color: SERIES_COLORS[i % SERIES_COLORS.length]! }));
  const total = slices.reduce((s, x) => s + x.value, 0);
  const cx = 110;
  const cy = 110;
  const r = 100;
  const inner = 55;
  let angle = -Math.PI / 2;
  const paths: string[] = [];
  for (const s of slices) {
    if (!total || !s.value) continue;
    const sweep = (s.value / total) * Math.PI * 2;
    if (sweep >= Math.PI * 2 - 1e-9) {
      paths.push('<circle cx="' + cx + '" cy="' + cy + '" r="' + (r + inner) / 2 + '" fill="none" stroke="' + s.color + '" stroke-width="' + (r - inner) + '"><title>' + esc(s.name) + '</title></circle>');
      break;
    }
    const end = angle + sweep;
    const large = sweep > Math.PI ? 1 : 0;
    const p = (rad: number, a: number) => n2(cx + rad * Math.cos(a)) + ',' + n2(cy + rad * Math.sin(a));
    paths.push('<path d="M' + p(r, angle) + 'A' + r + ',' + r + ' 0 ' + large + ' 1 ' + p(r, end) + 'L' + p(inner, end) + 'A' + inner + ',' + inner + ' 0 ' + large + ' 0 ' + p(inner, angle) + 'Z" fill="' + s.color + '"><title>' + esc(s.name + ' : ' + s.value) + '</title></path>');
    angle = end;
  }
  const svg = '<svg class="chart pie" viewBox="0 0 220 220" font-size="' + FONT + '" role="img" aria-label="' + esc(label) + '">' + paths.join('') + '</svg>';
  return svg + legend(slices.map((s) => ({ label: s.name, color: s.color, extra: total ? Math.round((s.value / total) * 1000) / 10 + ' %' : undefined })));
}

/**
 * A line, area, bar or composed chart (or a pie) as SVG with its legend; hidden series stay out, as on the board.
 * Other kinds have no static drawing: '' (the export shows their data table instead). Horizontal bars are drawn upright.
 */
export function chartSvg(c: Content<'chart'>, label: string): string {
  if (c.kind === 'pie') return pie(c, label);
  if (!isCartesian(c.kind)) return '';
  // How each series is drawn: a composed chart says so per series (line by default).
  const markOf = (s: { type?: 'line' | 'area' | 'bar' }) => (c.kind === 'composed' ? (s.type ?? 'line') : (c.kind as 'line' | 'area' | 'bar'));
  const series = c.series.map((s, i) => ({ ...s, mark: markOf(s), color: SERIES_COLORS[i % SERIES_COLORS.length]! })).filter((s) => !s.hidden);
  const bars = series.filter((s) => s.mark === 'bar');
  const isBand = bars.length > 0;
  const keys = series.map((s) => s.key);
  const [lo, hi] = chartDomain(c, keys);
  const n = c.data.length;
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const band = n > 0 ? plotW / n : plotW;
  // Text sizes are in SVG units (font-size on the root), so labels scale with the drawing like the marks.
  // Bars sit in the middle of their band; lines and areas run edge to edge.
  const X = (i: number) => PAD.left + (isBand ? band * (i + 0.5) : n > 1 ? (plotW * i) / (n - 1) : plotW / 2);
  const Y = (v: number) => PAD.top + plotH - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * plotH;
  const parts: string[] = [];
  const step = niceStep(hi - lo);
  for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) {
    parts.push('<line x1="' + PAD.left + '" x2="' + (W - PAD.right) + '" y1="' + n2(Y(t)) + '" y2="' + n2(Y(t)) + '" class="grid"/>');
    parts.push('<text x="' + (PAD.left - 6) + '" y="' + n2(Y(t)) + '" class="tick" text-anchor="end" dominant-baseline="middle">' + esc(formatCompact(t)) + '</text>');
  }
  const labelEvery = Math.max(1, Math.ceil(n / 8));
  c.data.forEach((row, i) => {
    if (i % labelEvery !== 0 && i !== n - 1) return;
    parts.push('<text x="' + n2(X(i)) + '" y="' + (H - 8) + '" class="tick" text-anchor="middle">' + esc(String(row[c.x] ?? '')) + '</text>');
  });
  const indexOf = (v: string | number) => c.data.findIndex((row) => row[c.x] === v || String(row[c.x]) === String(v));
  for (const a of c.annotations ?? []) {
    const color = a.status ? STATUS_COLOR[a.status] : 'var(--color-text-secondary)';
    if (a.kind === 'line') {
      if (a.axis === 'y' && typeof a.value === 'number') parts.push('<line x1="' + PAD.left + '" x2="' + (W - PAD.right) + '" y1="' + n2(Y(a.value)) + '" y2="' + n2(Y(a.value)) + '" stroke="' + color + '" stroke-dasharray="4 3"/>');
      else if (a.axis === 'x' && indexOf(a.value) >= 0) parts.push('<line x1="' + n2(X(indexOf(a.value))) + '" x2="' + n2(X(indexOf(a.value))) + '" y1="' + PAD.top + '" y2="' + (PAD.top + plotH) + '" stroke="' + color + '" stroke-dasharray="4 3"/>');
      if (a.label) parts.push('<text x="' + (W - PAD.right) + '" y="' + n2(a.axis === 'y' && typeof a.value === 'number' ? Y(a.value) - 4 : PAD.top + FONT) + '" class="tick" text-anchor="end" fill="' + color + '">' + esc(a.label) + '</text>');
    } else if (a.axis === 'y') {
      const y1 = Y(Math.max(Number(a.from), Number(a.to)));
      const y2 = Y(Math.min(Number(a.from), Number(a.to)));
      parts.push('<rect x="' + PAD.left + '" width="' + plotW + '" y="' + n2(y1) + '" height="' + n2(y2 - y1) + '" fill="' + color + '" fill-opacity="0.12"/>');
    } else {
      const i1 = indexOf(a.from);
      const i2 = indexOf(a.to);
      if (i1 >= 0 && i2 >= 0) {
        const half = isBand ? band / 2 : 0;
        const x1 = X(Math.min(i1, i2)) - half;
        const x2 = X(Math.max(i1, i2)) + half;
        parts.push('<rect x="' + n2(x1) + '" width="' + n2(x2 - x1) + '" y="' + PAD.top + '" height="' + plotH + '" fill="' + color + '" fill-opacity="0.12"/>');
      }
    }
  }
  const base = Y(Math.max(lo, Math.min(hi, 0)));
  if (isBand) {
    const groups = c.stacked ? 1 : Math.max(1, bars.length);
    const barW = (band * 0.8) / groups;
    c.data.forEach((row, i) => {
      let pos = 0;
      let neg = 0;
      bars.forEach((s, j) => {
        const v = num(row[s.key]);
        if (v === null) return;
        let from = 0;
        if (c.stacked) {
          from = v >= 0 ? pos : neg;
          if (v >= 0) pos += v;
          else neg += v;
        }
        const yA = Y(from + v);
        const yB = Y(from);
        const x = X(i) - (band * 0.8) / 2 + (c.stacked ? 0 : j * barW);
        parts.push('<rect x="' + n2(x) + '" width="' + n2(Math.max(1, barW - 1)) + '" y="' + n2(Math.min(yA, yB)) + '" height="' + n2(Math.abs(yB - yA)) + '" fill="' + s.color + '"><title>' + esc(String(row[c.x] ?? '') + ' · ' + (s.label ?? s.key) + ' : ' + v) + '</title></rect>');
      });
    });
  }
  {
    const below = Array.from({ length: n }, () => 0);
    for (const s of series) {
      if (s.mark === 'bar') continue;
      const isArea = s.mark === 'area';
      const stackArea = c.stacked === true && isArea;
      const points: [number, number, number][] = [];
      c.data.forEach((row, i) => {
        const v = num(row[s.key]);
        if (v === null) return;
        const from = stackArea ? below[i]! : 0;
        if (stackArea) below[i] = from + v;
        points.push([X(i), Y(from + v), stackArea ? Y(from) : base]);
      });
      if (!points.length) continue;
      const line = points.map(([x, y]) => n2(x) + ',' + n2(y)).join(' ');
      if (isArea) {
        const back = points.toReversed().map(([x, , b]) => n2(x) + ',' + n2(b)).join(' ');
        parts.push('<polygon points="' + line + ' ' + back + '" fill="' + s.color + '" fill-opacity="0.25"/>');
      }
      parts.push('<polyline points="' + line + '" fill="none" stroke="' + s.color + '" stroke-width="2" stroke-linejoin="round"/>');
    }
  }
  parts.push('<line x1="' + PAD.left + '" x2="' + (W - PAD.right) + '" y1="' + n2(base) + '" y2="' + n2(base) + '" class="axis"/>');
  const svg = '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" font-size="' + FONT + '" role="img" aria-label="' + esc(label) + '">' + parts.join('') + '</svg>';
  return svg + (series.length > 1 || c.unit ? legend(series.map((s) => ({ label: (s.label ?? s.key) + (c.unit ? ' (' + c.unit + ')' : ''), color: s.color }))) : '');
}

/** A KPI's recent values as a small trend line. */
export function sparklineSvg(values: number[], color: string): string {
  const finite = values.filter(Number.isFinite);
  if (finite.length < 2) return '';
  const lo = Math.min(...finite);
  const hi = Math.max(...finite);
  const span = hi - lo || 1;
  const points = finite.map((v, i) => n2((i / (finite.length - 1)) * 100) + ',' + n2(22 - ((v - lo) / span) * 20)).join(' ');
  return '<svg class="sparkline" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true"><polyline points="' + points + '" fill="none" stroke="' + color + '" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>';
}

/** A gauge as a half ring filled up to the value. */
export function gaugeSvg(value: number, min: number, max: number, color: string, label: string): string {
  const ratio = Math.min(1, Math.max(0, (value - min) / (max - min)));
  const r = 40;
  const at = (t: number) => n2(50 - r * Math.cos(Math.PI * t)) + ',' + n2(50 - r * Math.sin(Math.PI * t));
  const track = '<path d="M' + at(0) + 'A' + r + ',' + r + ' 0 0 1 ' + at(1) + '" fill="none" stroke="var(--color-background-muted)" stroke-width="10"/>';
  const fill = ratio > 0 ? '<path d="M' + at(0) + 'A' + r + ',' + r + ' 0 0 1 ' + at(ratio) + '" fill="none" stroke="' + color + '" stroke-width="10"/>' : '';
  return '<svg class="gauge" viewBox="0 0 100 56" role="img" aria-label="' + esc(label) + '">' + track + fill + '</svg>';
}

type Country = { iso: string; name: string; polygons: number[][][] };
const COUNTRIES = (countries as { countries: Country[] }).countries;

/**
 * A figure as SVG: shapes in the figure's frame, with the country outlines under them on a map.
 * The y axis points up, as in the live figure.
 */
export function figureSvg(c: Content<'figure'>, id: string, label: string): string {
  const { xMin, xMax, yMin, yMax } = figureBounds(c.view);
  const projection = c.view.geo?.projection;
  const py = (v: number) => (projection ? projectLat(v, projection) : v);
  const top = py(yMax);
  const bottom = py(yMin);
  const w = 600;
  const ratio = c.view.equalAspect || projection ? (top - bottom) / (xMax - xMin) : 0.6;
  const h = Math.max(120, Math.min(900, Math.round(w * ratio)));
  const X = (v: number) => ((v - xMin) / (xMax - xMin)) * w;
  const Y = (v: number) => ((top - py(v)) / (top - bottom)) * h;
  const parts: string[] = [];
  const arrow = 'arrow-' + id;
  parts.push('<defs><marker id="' + arrow + '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10Z" fill="context-stroke"/></marker></defs>');
  if (projection) {
    const fills = new Map(c.shapes.flatMap((s) => (s.kind === 'region' ? [[s.iso, s] as const] : [])));
    for (const country of COUNTRIES) {
      let d = '';
      for (const polygon of country.polygons) {
        for (const ring of polygon) {
          for (let i = 0; i < ring.length; i += 2) d += (i === 0 ? 'M' : 'L') + n2(X(ring[i]!)) + ',' + n2(Y(ring[i + 1]!));
          d += 'Z';
        }
      }
      const region = fills.get(country.iso);
      parts.push('<path d="' + d + '" fill="' + (region ? markColor(region.color) : 'var(--color-background-muted)') + '" fill-opacity="' + (region ? 0.55 : 1) + '" fill-rule="evenodd" class="border"><title>' + esc(region?.label ? country.name + ' : ' + region.label : country.name) + '</title></path>');
    }
  } else {
    if (c.view.grid) {
      const sx = niceStep(xMax - xMin, 8);
      const sy = niceStep(yMax - yMin, 8);
      for (let x = Math.ceil(xMin / sx) * sx; x <= xMax + 1e-9; x += sx) parts.push('<line x1="' + n2(X(x)) + '" x2="' + n2(X(x)) + '" y1="0" y2="' + h + '" class="grid"/>');
      for (let y = Math.ceil(yMin / sy) * sy; y <= yMax + 1e-9; y += sy) parts.push('<line x1="0" x2="' + w + '" y1="' + n2(Y(y)) + '" y2="' + n2(Y(y)) + '" class="grid"/>');
    }
    if (c.view.axes) {
      const ax = Math.min(xMax, Math.max(xMin, 0));
      const ay = Math.min(yMax, Math.max(yMin, 0));
      parts.push('<line x1="0" x2="' + w + '" y1="' + n2(Y(ay)) + '" y2="' + n2(Y(ay)) + '" class="axis"/><line x1="' + n2(X(ax)) + '" x2="' + n2(X(ax)) + '" y1="0" y2="' + h + '" class="axis"/>');
    }
  }
  const tag = (text: string | undefined, x: number, y: number) => (text ? '<text x="' + n2(X(x)) + '" y="' + n2(Y(y) - 6) + '" class="tick" text-anchor="middle">' + esc(text) + '</text>' : '');
  for (const s of c.shapes) {
    const color = s.kind === 'region' ? '' : markColor(s.color);
    switch (s.kind) {
      case 'point':
        parts.push('<circle cx="' + n2(X(s.x)) + '" cy="' + n2(Y(s.y)) + '" r="4" fill="' + color + '"/>' + tag(s.label, s.x, s.y));
        break;
      case 'segment':
      case 'vector':
        parts.push('<line x1="' + n2(X(s.from[0])) + '" y1="' + n2(Y(s.from[1])) + '" x2="' + n2(X(s.to[0])) + '" y2="' + n2(Y(s.to[1])) + '" stroke="' + color + '" stroke-width="2"' + (s.kind === 'vector' ? ' marker-end="url(#' + arrow + ')"' : s.dashed ? ' stroke-dasharray="6 4"' : '') + '/>' + tag(s.label, (s.from[0] + s.to[0]) / 2, (s.from[1] + s.to[1]) / 2));
        break;
      case 'line': {
        // Extended across the whole frame through its two points.
        const [[x1, y1], [x2, y2]] = s.through;
        const ends: [number, number][] =
          x1 === x2
            ? [
                [x1, yMin],
                [x1, yMax],
              ]
            : [
                [xMin, y1 + ((y2 - y1) * (xMin - x1)) / (x2 - x1)],
                [xMax, y1 + ((y2 - y1) * (xMax - x1)) / (x2 - x1)],
              ];
        parts.push('<line x1="' + n2(X(ends[0]![0])) + '" y1="' + n2(Y(ends[0]![1])) + '" x2="' + n2(X(ends[1]![0])) + '" y2="' + n2(Y(ends[1]![1])) + '" stroke="' + color + '" stroke-width="1.5"' + (s.dashed ? ' stroke-dasharray="6 4"' : '') + '/>' + tag(s.label, x2, y2));
        break;
      }
      case 'circle':
        parts.push('<ellipse cx="' + n2(X(s.center[0])) + '" cy="' + n2(Y(s.center[1])) + '" rx="' + n2(Math.abs(X(s.center[0] + s.r) - X(s.center[0]))) + '" ry="' + n2(Math.abs(Y(s.center[1] + s.r) - Y(s.center[1]))) + '" stroke="' + color + '" stroke-width="2" fill="' + (s.fill ? color : 'none') + '" fill-opacity="0.2"/>' + tag(s.label, s.center[0], s.center[1] + s.r));
        break;
      case 'polygon':
      case 'polyline': {
        const pts = s.points.map(([x, y]) => n2(X(x)) + ',' + n2(Y(y))).join(' ');
        const fill = s.kind === 'polygon' && s.fill ? color : 'none';
        parts.push('<' + s.kind + ' points="' + pts + '" stroke="' + color + '" stroke-width="2" fill="' + fill + '" fill-opacity="0.2"/>' + tag(s.label, s.points[0]![0], s.points[0]![1]));
        break;
      }
      case 'text':
        parts.push('<text x="' + n2(X(s.x)) + '" y="' + n2(Y(s.y)) + '" text-anchor="middle" dominant-baseline="middle" fill="' + (s.color === undefined ? 'var(--color-text-primary)' : color) + '">' + esc(s.text) + '</text>');
        break;
      case 'region':
        break;
    }
  }
  return '<svg class="figure" viewBox="0 0 ' + w + ' ' + h + '" font-size="' + (FONT + 1) + '" role="img" aria-label="' + esc(label) + '">' + parts.join('') + '</svg>';
}
