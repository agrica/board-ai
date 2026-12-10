import * as z from 'zod';
// With its extension: the CLI's restore check imports this file under plain Node (type stripping), which resolves no
// extensionless path. Keep every relative import of this file in that form.
import { CHART_KINDS, chartTree, hasValueAxes, isCartesian, isSingleSeries, sankeyGraph } from './chart-shapes.ts';

// The board page imports this module too, and its CSP has no 'unsafe-eval': without this, zod probes
// new Function() at first parse and the browser logs a blocked-eval report. The JIT only speeds up big objects.
z.config({ jitless: true });

/** Board and card ids: lowercase slugs, safe as file names and URL segments. */
/** Exported so the skill's documented rule can be checked against it. */
export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const Id = z
  .string()
  .regex(ID_PATTERN, 'Use 1-64 lowercase letters, digits, "-" or "_", starting with a letter or digit.');

export const Tone = z.enum(['neutral', 'info', 'success', 'warning', 'error']);
export const Status = z.enum(['ok', 'warning', 'error', 'info', 'unknown']);
const Cell = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]);
// Strict objects: a misspelled or invented field comes back to the model as an error naming it,
// instead of being dropped while the call reports success.
const obj = z.strictObject;
const ID_SOURCE = '[a-z0-9][a-z0-9_-]{0,63}';
/** Links between cards and boards, written by id so they survive a rename of the page URL scheme. */
export const CARD_LINK = new RegExp(`^card:(${ID_SOURCE})$`);
export const BOARD_LINK = new RegExp(`^board:(${ID_SOURCE})(?:#(${ID_SOURCE}))?$`);
// One regex rather than a refine, so the tool's JSON Schema still carries the pattern; the scheme is matched
// case-insensitively by hand because the ids after card: and board: must stay lowercase.
const Href = z
  .string()
  .max(2048)
  .regex(
    new RegExp(`^(?:[Hh][Tt][Tt][Pp][Ss]?://|/(?!/)|#|card:${ID_SOURCE}$|board:${ID_SOURCE}(?:#${ID_SOURCE})?$)`),
    'Use an http(s) URL, a /path, a #anchor, card:<id> (a card of this board) or board:<id>[#<card>].',
  );
const duplicates = (ids: string[]) => [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];

/** Defaults the renderer applies to omitted fields; also quoted in the tool descriptions. */
export const CARD_DEFAULTS = { span: 4, size: 'md', progressMax: 100 } as const;

export const KpiContent = obj({
  type: z.literal('kpi'),
  value: z.union([z.string(), z.number()]).describe('Main figure, already formatted or raw number.'),
  unit: z.string().max(16).optional().describe('Unit shown after the value, e.g. "%", "ms", "k€".'),
  caption: z.string().max(200).optional().describe('One short line under the value.'),
  delta: z
    .object({
      value: z.string().max(32).describe('Formatted change, e.g. "+4.2%".'),
      direction: z.enum(['up', 'down', 'flat']),
      sentiment: z.enum(['positive', 'negative', 'neutral']).optional().describe('Whether the change is good; defaults from direction (up = positive).'),
    })
    .optional(),
  status: Status.optional(),
  sparkline: z.array(z.number()).max(500).optional().describe('Recent values, oldest first, drawn as a small trend line.'),
});

export const MarkdownContent = obj({
  type: z.literal('markdown'),
  markdown: z.string().max(50_000),
});

export const TableContent = obj({
  type: z.literal('table'),
  columns: z
    .array(
      obj({
        key: z.string().max(64),
        header: z.string().max(120),
        align: z.enum(['start', 'center', 'end']).optional(),
        format: z.enum(['text', 'number', 'percent', 'date', 'status']).optional().describe('"status" renders ok|warning|error|info|unknown as a colored dot.'),
      }),
    )
    .min(1)
    .max(20),
  rows: z.array(z.record(z.string(), Cell)).max(1000),
  density: z.enum(['compact', 'balanced', 'spacious']).optional(),
});

export const ListContent = obj({
  type: z.literal('list'),
  items: z
    .array(
      obj({
        label: z.string().max(200),
        description: z.string().max(1000).optional(),
        meta: z.string().max(100).optional().describe('Short trailing text, e.g. an owner or a date.'),
        status: Status.optional(),
        href: Href.optional(),
      }),
    )
    .max(200),
  ordered: z.boolean().optional(),
});

export const StatusContent = obj({
  type: z.literal('status'),
  items: z
    .array(
      obj({
        label: z.string().max(200),
        status: Status,
        detail: z.string().max(1000).optional(),
        updatedAt: z.string().optional().describe('ISO date-time of the last check.'),
      }),
    )
    .max(200),
});

export const ProgressContent = obj({
  type: z.literal('progress'),
  items: z
    .array(
      obj({
        label: z.string().max(200),
        value: z.number(),
        max: z.number().positive().optional().describe(`Default ${CARD_DEFAULTS.progressMax}.`),
        status: Status.optional(),
        valueLabel: z.string().max(32).optional().describe('Overrides the default percentage label, e.g. "42 / 60".'),
      }),
    )
    .max(50),
});

const AxisValue = z.union([z.number(), z.string().max(200)]);
const ChartAnnotation = z.discriminatedUnion('kind', [
  obj({
    kind: z.literal('line'),
    axis: z.enum(['x', 'y']).describe('"y": a horizontal line at a value (a threshold); "x": a vertical line at a category or x value (an event).'),
    value: AxisValue,
    label: z.string().max(100).optional(),
    status: Status.optional().describe('Colors the line; default neutral.'),
  }),
  obj({
    kind: z.literal('band'),
    axis: z.enum(['x', 'y']).optional().describe('Default "x": a span of categories (an incident window); "y": a value range (a target zone).'),
    from: AxisValue,
    to: AxisValue,
    label: z.string().max(100).optional(),
    status: Status.optional(),
  }),
]);

export const ChartContent = obj({
  type: z.literal('chart'),
  kind: z
    .enum(CHART_KINDS)
    .describe(
      'line/area/bar: trends and comparisons over categories; composed: bars, lines and areas on one axis (series[].type); scatter: numeric x against y (sizeKey for bubbles); radar: rows are axes, series are shapes; radialBar, pie, funnel: one value per row; treemap, sunburst: a hierarchy (parentKey); sankey: flows from x to targetKey.',
    ),
  x: z.string().max(64).describe('Key of the category / x-axis field in each data row (pie, funnel, radialBar: the item name; treemap/sunburst: the node name; sankey: the flow source; scatter: a number).'),
  series: z
    .array(
      obj({
        key: z.string().max(64),
        label: z.string().max(120).optional(),
        hidden: z.boolean().optional().describe('Start with this series switched off; the user can show it from the legend.'),
        type: z.enum(['line', 'area', 'bar']).optional().describe('composed only: how this series is drawn (default line).'),
      }),
    )
    .min(1)
    .max(10)
    .describe('Numeric fields to plot (pie, funnel, radialBar, treemap, sunburst, sankey: exactly one, the size or flow value).'),
  data: z.array(z.record(z.string(), z.union([z.string().max(200), z.number(), z.null()]))).max(2000),
  stacked: z.boolean().optional().describe('line, area, bar, composed: stack the series.'),
  horizontal: z.boolean().optional().describe('bar only: bars run left to right, categories down the y axis (long labels, rankings).'),
  sizeKey: z.string().max(64).optional().describe('scatter only: numeric field setting each point size (a bubble chart).'),
  parentKey: z.string().max(64).optional().describe('treemap/sunburst only: field naming the parent row (its x value); empty for top-level nodes. A parent is sized by the sum of its children.'),
  targetKey: z.string().max(64).optional().describe('sankey only (required): field naming where each flow goes; x names where it comes from.'),
  unit: z.string().max(16).optional(),
  annotations: z.array(ChartAnnotation).max(20).optional().describe('Reference lines (thresholds, events) and bands (windows, target zones); line, area, bar, composed and scatter only.'),
  yDomain: z.tuple([z.number(), z.number()]).optional().describe('Fixed y-axis range [min, max] instead of fitting the data, e.g. [0, 100] for percentages (line, area, bar, composed, scatter; radialBar: the value of a full turn).'),
  zoom: z.boolean().optional().describe('line, area, bar, composed: show a range slider under the chart; it appears on its own past 60 points.'),
}).superRefine((chart, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  const { kind } = chart;
  if (isSingleSeries(kind) && chart.series.length !== 1) issue(['series'], `A ${kind} chart takes exactly one series (got ${chart.series.length}).`);
  if (chart.annotations?.length && !hasValueAxes(kind)) issue(['annotations'], `A ${kind} chart has no value axes: remove the annotations or use a line, area, bar, composed or scatter chart.`);
  if (chart.yDomain && !hasValueAxes(kind) && kind !== 'radialBar') issue(['yDomain'], `yDomain applies to line, area, bar, composed, scatter and radialBar charts, not ${kind}.`);
  if (chart.zoom && !isCartesian(kind)) issue(['zoom'], `zoom applies to line, area, bar and composed charts, not ${kind}.`);
  if (chart.stacked && !isCartesian(kind)) issue(['stacked'], `stacked applies to line, area, bar and composed charts, not ${kind}.`);
  if (chart.horizontal && kind !== 'bar') issue(['horizontal'], 'horizontal applies to bar charts only.');
  if (chart.sizeKey !== undefined && kind !== 'scatter') issue(['sizeKey'], 'sizeKey applies to scatter charts only.');
  if (chart.parentKey !== undefined && kind !== 'treemap' && kind !== 'sunburst') issue(['parentKey'], 'parentKey applies to treemap and sunburst charts only.');
  if (chart.targetKey !== undefined && kind !== 'sankey') issue(['targetKey'], 'targetKey applies to sankey charts only.');
  if (kind === 'sankey' && chart.targetKey === undefined) issue(['targetKey'], 'A sankey chart needs targetKey: the field naming where each flow goes.');
  chart.series.forEach((s, i) => {
    if (s.type !== undefined && kind !== 'composed') issue(['series', i, 'type'], `series type applies to composed charts only (this is ${kind}).`);
  });
  if (chart.yDomain && !(chart.yDomain[0] < chart.yDomain[1])) {
    ctx.addIssue({ code: 'custom', path: ['yDomain'], message: `yDomain must be [min, max] with min < max (got [${chart.yDomain.join(', ')}]).` });
  }
  chart.annotations?.forEach((a, i) => {
    // A y position is a value on the numeric axis; a string there would silently draw nothing.
    const yAxis = a.axis === 'y';
    const values = a.kind === 'line' ? { value: a.value } : { from: a.from, to: a.to };
    for (const [field, v] of Object.entries(values)) {
      if (yAxis && typeof v !== 'number') ctx.addIssue({ code: 'custom', path: ['annotations', i, field], message: `A y-axis annotation takes a number (got "${v}").` });
    }
  });
  if (chart.data.length === 0) return;
  // A key that matches no row draws an empty chart while the call succeeds: say so instead.
  const present = new Set(chart.data.flatMap((row) => Object.keys(row)));
  const found = [...present].join(', ');
  const known = (path: (string | number)[], key: string | undefined) => {
    if (key !== undefined && !present.has(key)) issue(path, `No data row has the key "${key}" (keys: ${found}).`);
  };
  known(['x'], chart.x);
  chart.series.forEach((s, i) => known(['series', i, 'key'], s.key));
  known(['sizeKey'], chart.sizeKey);
  known(['parentKey'], chart.parentKey);
  known(['targetKey'], chart.targetKey);
  if (!present.has(chart.x) || !chart.series.every((s) => present.has(s.key))) return;
  if (kind === 'scatter') {
    const at = chart.data.findIndex((row) => row[chart.x] !== null && row[chart.x] !== undefined && typeof row[chart.x] !== 'number');
    if (at >= 0) issue(['data', at, chart.x], `A scatter chart plots numbers on x: "${chart.x}" is "${chart.data[at]![chart.x]}" here.`);
  }
  const value = chart.series[0]!.key;
  try {
    if (kind === 'treemap' || kind === 'sunburst') chartTree(chart.data, chart.x, value, chart.parentKey);
    if (kind === 'sankey' && chart.targetKey !== undefined) sankeyGraph(chart.data, chart.x, chart.targetKey, value);
  } catch (error) {
    issue(['data'], (error as Error).message);
  }
});

export const MetadataContent = obj({
  type: z.literal('metadata'),
  items: z.array(obj({ label: z.string().max(200), value: z.string().max(1000) })).max(100),
  columns: z.number().int().min(1).max(4).optional(),
});

export const CodeContent = obj({
  type: z.literal('code'),
  code: z.string().max(50_000),
  language: z.string().max(32).optional(),
  filename: z.string().max(200).optional(),
  diff: z.boolean().optional().describe('Render the code as a unified diff: lines starting with + are added, - removed, @@ a hunk header.'),
  highlightLines: z
    .array(z.number().int().min(1))
    .max(500)
    .optional()
    .describe('Line numbers to highlight, counted like the gutter (so they start at startLine).'),
  startLine: z.number().int().min(1).max(10_000_000).optional().describe('Number of the first line, for an excerpt of a longer file. Default 1.'),
  lineNumbers: z.boolean().optional().describe('Show a line-number gutter.'),
});

export const MathContent = obj({
  type: z.literal('math'),
  latex: z.string().min(1).max(5000).describe('One LaTeX formula without $ delimiters, shown in display style.'),
  caption: z.string().max(200).optional(),
});

export const GaugeContent = obj({
  type: z.literal('gauge'),
  items: z
    .array(
      obj({
        label: z.string().max(200),
        value: z.number(),
        min: z.number().optional().describe('Default 0.'),
        max: z.number().optional().describe('Default 100.'),
        unit: z.string().max(16).optional(),
        thresholds: z
          .array(obj({ at: z.number(), status: Status }))
          .max(10)
          .optional()
          .describe('Ascending steps: the gauge takes the status of the last step whose "at" is at or below the value.'),
        caption: z.string().max(200).optional(),
      }),
    )
    .max(6),
}).superRefine((gauge, ctx) => {
  gauge.items.forEach((item, i) => {
    const min = item.min ?? 0;
    const max = item.max ?? 100;
    if (min >= max) ctx.addIssue({ code: 'custom', path: ['items', i, 'max'], message: `max (${max}) must be greater than min (${min}).` });
    item.thresholds?.forEach((t, j, all) => {
      if (j > 0 && t.at <= all[j - 1]!.at) {
        ctx.addIssue({ code: 'custom', path: ['items', i, 'thresholds', j, 'at'], message: `Thresholds must be in strictly ascending order of "at" (${t.at} follows ${all[j - 1]!.at}).` });
      }
    });
  });
});

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

export const LogContent = obj({
  type: z.literal('log'),
  lines: z
    .array(
      obj({
        text: z.string().max(2000),
        level: z.enum(LOG_LEVELS).optional(),
        time: z.string().max(64).optional().describe('ISO date-time or free text, shown before the line.'),
      }),
    )
    .max(2000)
    .describe('Oldest first. Append with board_patch_cards (or board_patch_card) ops and keep the last N lines.'),
  follow: z.boolean().optional().describe('Keep the view scrolled to the newest line unless the user scrolled up.'),
});

export const KanbanContent = obj({
  type: z.literal('kanban'),
  columns: z
    .array(obj({ id: Id, label: z.string().min(1).max(120), status: Status.optional() }))
    .min(2)
    .max(6),
  items: z
    .array(
      obj({
        label: z.string().max(200),
        column: Id.describe('Id of one of the columns.'),
        description: z.string().max(1000).optional(),
        meta: z.string().max(100).optional(),
        status: Status.optional(),
        href: Href.optional(),
      }),
    )
    .max(200),
}).superRefine((kanban, ctx) => {
  const ids = kanban.columns.map((c) => c.id);
  const dup = duplicates(ids);
  if (dup.length) ctx.addIssue({ code: 'custom', path: ['columns'], message: `Duplicate column ids: ${dup.join(', ')}.` });
  const known = new Set(ids);
  kanban.items.forEach((item, i) => {
    if (!known.has(item.column)) {
      ctx.addIssue({ code: 'custom', path: ['items', i, 'column'], message: `Unknown column "${item.column}" (columns: ${ids.join(', ')}).` });
    }
  });
});

const Coord = z.number();
const XY = z.tuple([Coord, Coord]);
/** A palette index (0-9, the chart series colors) or a status; no free colors so figures follow the theme. */
const Color = z.union([z.number().int().min(0).max(9), Status]);
const ShapeColor = Color.optional();
const Label = z.string().max(100).optional();
export const FIGURE_MAX_POINTS = 10_000;

const FigureShape = z.discriminatedUnion('kind', [
  obj({ kind: z.literal('point'), x: Coord, y: Coord, label: Label, color: ShapeColor }),
  obj({ kind: z.literal('segment'), from: XY, to: XY, label: Label, color: ShapeColor, dashed: z.boolean().optional() }),
  obj({ kind: z.literal('vector'), from: XY, to: XY, label: Label, color: ShapeColor }),
  obj({ kind: z.literal('line'), through: z.tuple([XY, XY]), label: Label, color: ShapeColor, dashed: z.boolean().optional() }),
  obj({ kind: z.literal('circle'), center: XY, r: z.number().positive(), label: Label, color: ShapeColor, fill: z.boolean().optional() }),
  obj({ kind: z.literal('polygon'), points: z.array(XY).min(3).max(2000), label: Label, color: ShapeColor, fill: z.boolean().optional() }),
  obj({ kind: z.literal('polyline'), points: z.array(XY).min(2).max(2000), label: Label, color: ShapeColor }),
  obj({ kind: z.literal('text'), x: Coord, y: Coord, text: z.string().min(1).max(200), color: ShapeColor }),
  obj({
    kind: z.literal('region'),
    iso: z.string().regex(/^[A-Z]{3}$/, 'Use an ISO 3166-1 alpha-3 country code in capitals, e.g. "FRA".').describe('ISO 3166-1 alpha-3 country code, e.g. "FRA", "DEU".'),
    color: Color,
    label: Label,
  }),
]);

/** Map frames for view.geo.region, in degrees [lon, lat]; the world one leaves out Antarctica. */
export const GEO_REGIONS = {
  world: { xMin: -180, xMax: 180, yMin: -58, yMax: 84 },
  europe: { xMin: -25, xMax: 45, yMin: 34, yMax: 72 },
} as const;

type FigureViewInput = { xMin?: number; xMax?: number; yMin?: number; yMax?: number; geo?: { region?: keyof typeof GEO_REGIONS } };

/** The frame a figure draws: its own bounds, or for a map without bounds the frame of its region. */
export function figureBounds(view: FigureViewInput): { xMin: number; xMax: number; yMin: number; yMax: number } {
  const { xMin, xMax, yMin, yMax } = view;
  if (xMin !== undefined && xMax !== undefined && yMin !== undefined && yMax !== undefined) return { xMin, xMax, yMin, yMax };
  return GEO_REGIONS[view.geo?.region ?? 'world'];
}

export const FigureContent = obj({
  type: z.literal('figure'),
  view: obj({
    xMin: z.number().optional().describe('Required unless view.geo is set (then: west longitude, default from geo.region).'),
    xMax: z.number().optional(),
    yMin: z.number().optional(),
    yMax: z.number().optional(),
    geo: obj({
      projection: z.enum(['equirect', 'mercator']).describe('equirect: plain lon/lat grid; mercator: the familiar web map, stretched near the poles.'),
      region: z.enum(['world', 'europe']).optional().describe('Frame used when xMin..yMax are omitted; default world.'),
    })
      .optional()
      .describe('Draw country borders under the shapes: coordinates become [longitude, latitude] in degrees, and "region" shapes fill countries.'),
    grid: z.boolean().optional().describe('Draw a light grid at round steps.'),
    axes: z.boolean().optional().describe('Draw the x and y axes through 0 with a few tick labels.'),
    equalAspect: z.boolean().optional().describe('One unit has the same length on both axes, so circles stay round.'),
  }),
  shapes: z.array(FigureShape).max(200),
  description: z.string().max(300).optional().describe('What the figure shows, read by screen readers.'),
}).superRefine((figure, ctx) => {
  const { geo } = figure.view;
  const bounds = ['xMin', 'xMax', 'yMin', 'yMax'] as const;
  const given = bounds.filter((k) => figure.view[k] !== undefined);
  if (!geo && given.length < 4) {
    ctx.addIssue({ code: 'custom', path: ['view'], message: `view needs xMin, xMax, yMin and yMax (missing: ${bounds.filter((k) => !given.includes(k)).join(', ')}).` });
  } else if (geo && given.length > 0 && given.length < 4) {
    ctx.addIssue({ code: 'custom', path: ['view'], message: 'With view.geo, give all four bounds (xMin, xMax, yMin, yMax in degrees) or none to use geo.region.' });
  }
  const { xMin, xMax, yMin, yMax } = figureBounds(figure.view);
  if (xMin >= xMax) ctx.addIssue({ code: 'custom', path: ['view', 'xMax'], message: `xMax (${xMax}) must be greater than xMin (${xMin}).` });
  if (yMin >= yMax) ctx.addIssue({ code: 'custom', path: ['view', 'yMax'], message: `yMax (${yMax}) must be greater than yMin (${yMin}).` });
  if (geo) {
    if (xMin < -180 || xMax > 180) ctx.addIssue({ code: 'custom', path: ['view', 'xMin'], message: 'With view.geo, longitudes (xMin, xMax) stay within -180..180.' });
    // Mercator stretches to infinity at the poles: the frame stops where web maps do.
    const limit = geo.projection === 'mercator' ? 85 : 90;
    if (yMin < -limit || yMax > limit) ctx.addIssue({ code: 'custom', path: ['view', 'yMin'], message: `With the ${geo.projection} projection, latitudes (yMin, yMax) stay within -${limit}..${limit}.` });
  }
  let points = 0;
  figure.shapes.forEach((shape, i) => {
    if (shape.kind === 'region' && !geo) {
      ctx.addIssue({ code: 'custom', path: ['shapes', i, 'kind'], message: 'A "region" shape fills a country on a map: set view.geo first.' });
    }
    if (shape.kind === 'polygon' || shape.kind === 'polyline') points += shape.points.length;
    if (shape.kind === 'line') {
      const [[x1, y1], [x2, y2]] = shape.through;
      if (x1 === x2 && y1 === y2) ctx.addIssue({ code: 'custom', path: ['shapes', i, 'through'], message: 'A line needs two distinct points.' });
    }
  });
  if (points > FIGURE_MAX_POINTS) {
    ctx.addIssue({ code: 'custom', path: ['shapes'], message: `Polygons and polylines hold ${points} points in total; the limit is ${FIGURE_MAX_POINTS}.` });
  }
});

export const AlertContent = obj({
  type: z.literal('alert'),
  status: z.enum(['info', 'success', 'warning', 'error']),
  message: z.string().max(300),
  description: z.string().max(1000).optional(),
});

export const TIMELINE_MAX_LANES = 12;

export const TimelineContent = obj({
  type: z.literal('timeline'),
  scale: z
    .enum(['list', 'time'])
    .optional()
    .describe('"list" (default): one row per event. "time": events drawn on a time axis, as bars (start..end) or milestones, in lanes, with a "now" marker.'),
  events: z
    .array(
      obj({
        time: z.string().max(64).describe('ISO date-time, or free text such as "J-3".'),
        label: z.string().max(200),
        description: z.string().max(1000).optional(),
        status: Status.optional(),
        start: z.string().max(64).optional().describe('ISO start; on the time scale it defaults to "time".'),
        end: z.string().max(64).optional().describe('ISO end: the event is drawn as a bar from start to end, else as a milestone.'),
        lane: z.string().max(64).optional().describe(`Row of the time scale, e.g. a team or a host (at most ${TIMELINE_MAX_LANES} lanes).`),
      }),
    )
    .max(200),
}).superRefine((timeline, ctx) => {
  const lanes = new Set(timeline.events.map((e) => e.lane ?? ''));
  if (lanes.size > TIMELINE_MAX_LANES) {
    ctx.addIssue({ code: 'custom', path: ['events'], message: `At most ${TIMELINE_MAX_LANES} lanes (got ${lanes.size}).` });
  }
  if (timeline.scale !== 'time') return;
  timeline.events.forEach((event, i) => {
    const start = event.start ?? event.time;
    const from = isoTime(start);
    if (from === null) {
      ctx.addIssue({ code: 'custom', path: ['events', i, event.start === undefined ? 'time' : 'start'], message: `On the time scale each event needs an ISO start (got "${start}").` });
    }
    if (event.end === undefined) return;
    const to = isoTime(event.end);
    if (to === null) ctx.addIssue({ code: 'custom', path: ['events', i, 'end'], message: `end must be an ISO date-time (got "${event.end}").` });
    else if (from !== null && to < from) ctx.addIssue({ code: 'custom', path: ['events', i, 'end'], message: `end (${event.end}) is before start (${start}).` });
  });
});

/** Milliseconds of an ISO date or date-time, or null for free text such as "J-3". */
export function isoTime(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

const PROMPT_FIELD_KINDS = ['choice', 'checkbox', 'text', 'number'] as const;
const PromptField = obj({
  id: Id,
  kind: z.enum(PROMPT_FIELD_KINDS).describe('choice: pick among options; checkbox: yes/no; text: free text; number.'),
  label: z.string().min(1).max(200),
  options: z.array(z.string().min(1).max(200)).min(2).max(20).optional().describe('Choices of a "choice" field.'),
  multiple: z.boolean().optional().describe('A "choice" field that accepts several options.'),
  min: z.number().optional().describe('number: smallest value; text: shortest length.'),
  max: z.number().optional().describe('number: largest value; text: longest length (default 2000).'),
  required: z.boolean().optional().describe('The form cannot be sent without it; a required checkbox must be checked.'),
});
type PromptFieldT = z.infer<typeof PromptField>;
const AnswerValue = z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(200)).max(20)]);
export const PromptAnswerValues = z.record(Id, AnswerValue);
export type PromptAnswerValuesT = z.infer<typeof PromptAnswerValues>;
export const PROMPT_TEXT_MAX = 2000;

/**
 * Checks answer values against a prompt's fields and returns one readable message per problem (empty when valid).
 * Shared by the answer route and the form, so the browser refuses exactly what the server would.
 */
export function checkPromptAnswer(fields: readonly PromptFieldT[], values: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const known = new Set(fields.map((f) => f.id));
  for (const key of Object.keys(values)) if (!known.has(key)) errors.push(`Unknown field "${key}".`);
  for (const field of fields) {
    const v = values[field.id];
    const empty = v === undefined || v === '' || (Array.isArray(v) && v.length === 0) || (field.kind === 'checkbox' && v === false);
    if (empty) {
      if (field.required) errors.push(`"${field.label}" is required.`);
      if (v === undefined || v === '' || v === false) continue;
    }
    switch (field.kind) {
      case 'checkbox':
        if (typeof v !== 'boolean') errors.push(`"${field.label}" takes true or false.`);
        break;
      case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`"${field.label}" takes a number.`);
        else if ((field.min !== undefined && v < field.min) || (field.max !== undefined && v > field.max)) {
          errors.push(`"${field.label}" must be between ${field.min ?? '-∞'} and ${field.max ?? '∞'} (got ${v}).`);
        }
        break;
      case 'text': {
        if (typeof v !== 'string') {
          errors.push(`"${field.label}" takes text.`);
          break;
        }
        const max = Math.min(field.max ?? PROMPT_TEXT_MAX, PROMPT_TEXT_MAX);
        if (v.length > max || (field.min !== undefined && v.length < field.min)) {
          errors.push(`"${field.label}" must be ${field.min ?? 0} to ${max} characters long (got ${v.length}).`);
        }
        break;
      }
      case 'choice': {
        const picked = Array.isArray(v) ? v : [v];
        if (Array.isArray(v) && !field.multiple) errors.push(`"${field.label}" takes a single option.`);
        for (const p of picked) {
          if (typeof p !== 'string' || !field.options?.includes(p)) errors.push(`"${String(p)}" is not an option of "${field.label}" (options: ${field.options?.join(', ')}).`);
        }
        break;
      }
    }
  }
  return errors;
}

export const PromptContent = obj({
  type: z.literal('prompt'),
  question: z.string().min(1).max(2000).describe('Markdown: what you ask the user and why.'),
  fields: z.array(PromptField).min(1).max(10),
  submitLabel: z.string().min(1).max(40).optional().describe('Text of the send button, default "Envoyer".'),
  state: z.enum(['open', 'answered']).optional().describe('Set by the board when the user answers; default open.'),
  answer: obj({ values: PromptAnswerValues, at: z.string() }).optional().describe('Written by the board when the user answers; read it with board_await_answer.'),
}).superRefine((prompt, ctx) => {
  const dup = duplicates(prompt.fields.map((f) => f.id));
  if (dup.length) ctx.addIssue({ code: 'custom', path: ['fields'], message: `Duplicate field ids: ${dup.join(', ')}.` });
  prompt.fields.forEach((field, i) => {
    const at = (key: string) => ['fields', i, key];
    if (field.kind === 'choice' && !field.options) ctx.addIssue({ code: 'custom', path: at('options'), message: `The choice field "${field.id}" needs options (2 to 20).` });
    if (field.kind !== 'choice' && field.options) ctx.addIssue({ code: 'custom', path: at('options'), message: `options only apply to a choice field ("${field.id}" is ${field.kind}).` });
    if (field.kind !== 'choice' && field.multiple !== undefined) ctx.addIssue({ code: 'custom', path: at('multiple'), message: `multiple only applies to a choice field ("${field.id}" is ${field.kind}).` });
    if (field.kind !== 'number' && field.kind !== 'text' && (field.min !== undefined || field.max !== undefined)) {
      ctx.addIssue({ code: 'custom', path: at('min'), message: `min and max only apply to number and text fields ("${field.id}" is ${field.kind}).` });
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      ctx.addIssue({ code: 'custom', path: at('max'), message: `max (${field.max}) is below min (${field.min}).` });
    }
    if (field.options) {
      const same = duplicates(field.options);
      if (same.length) ctx.addIssue({ code: 'custom', path: at('options'), message: `Duplicate options: ${same.join(', ')}.` });
    }
  });
  if (prompt.answer) {
    if (prompt.state !== 'answered') ctx.addIssue({ code: 'custom', path: ['state'], message: 'A prompt with an answer must have state "answered".' });
    for (const message of checkPromptAnswer(prompt.fields, prompt.answer.values)) ctx.addIssue({ code: 'custom', path: ['answer', 'values'], message });
  } else if (prompt.state === 'answered') {
    // Without this an "answered" prompt with no values would read as the user having sent an empty form.
    ctx.addIssue({ code: 'custom', path: ['answer'], message: 'A prompt with state "answered" must carry the answer the board recorded.' });
  }
});

export const QuizContent = obj({
  type: z.literal('quiz'),
  questions: z
    .array(
      obj({
        id: Id,
        prompt: z.string().min(1).max(2000).describe('Markdown; LaTeX between $…$ or $$…$$.'),
        choices: z.array(z.string().min(1).max(500)).min(2).max(10).optional().describe('Multiple choice; omit for an open question whose answer is revealed.'),
        answer: z.string().min(1).max(2000).describe('The right answer: one of the choices when there are choices.'),
        explanation: z.string().max(2000).optional().describe('Markdown shown with the answer.'),
      }),
    )
    .min(1)
    .max(50),
  reveal: z.enum(['all', 'one-by-one']).optional().describe('"all" (default): every question visible, each with its own reveal button; "one-by-one": a question at a time.'),
}).superRefine((quiz, ctx) => {
  const dup = duplicates(quiz.questions.map((q) => q.id));
  if (dup.length) ctx.addIssue({ code: 'custom', path: ['questions'], message: `Duplicate question ids: ${dup.join(', ')}.` });
  quiz.questions.forEach((q, i) => {
    if (q.choices && !q.choices.includes(q.answer)) {
      ctx.addIssue({ code: 'custom', path: ['questions', i, 'answer'], message: `The answer "${q.answer}" is not one of the choices of "${q.id}".` });
    }
  });
});

export const TREE_MAX_NODES = 1000;

export const TreeContent = obj({
  type: z.literal('tree'),
  nodes: z
    .array(
      obj({
        id: Id,
        parent: Id.optional().describe('Id of the parent node; roots have none.'),
        label: z.string().min(1).max(200),
        meta: z.string().max(100).optional().describe('Short trailing text, e.g. a size or a count.'),
        status: Status.optional().describe('A collapsed node also shows the worst status found below it.'),
        href: Href.optional(),
        isOpen: z.boolean().optional().describe('Start expanded (roots start expanded by default).'),
      }),
    )
    .max(TREE_MAX_NODES)
    .describe('Flat list, parents before or after their children; order among siblings is kept.'),
}).superRefine((tree, ctx) => {
  const ids = tree.nodes.map((n) => n.id);
  const dup = duplicates(ids);
  if (dup.length) ctx.addIssue({ code: 'custom', path: ['nodes'], message: `Duplicate node ids: ${dup.join(', ')}.` });
  const parentOf = new Map(tree.nodes.map((n) => [n.id, n.parent]));
  tree.nodes.forEach((node, i) => {
    if (node.parent === undefined) return;
    if (!parentOf.has(node.parent)) ctx.addIssue({ code: 'custom', path: ['nodes', i, 'parent'], message: `Unknown parent "${node.parent}" for node "${node.id}".` });
  });
  // Walk up from each node; meeting the start again is a cycle. Each cycle is reported once, at its first node.
  const reported = new Set<string>();
  tree.nodes.forEach((node, i) => {
    const seen = new Set<string>([node.id]);
    let at = node.parent;
    while (at !== undefined && parentOf.has(at)) {
      if (at === node.id) {
        const cycle = [...seen];
        if (!cycle.some((id) => reported.has(id))) {
          cycle.forEach((id) => reported.add(id));
          ctx.addIssue({ code: 'custom', path: ['nodes', i, 'parent'], message: `Cycle in the tree: ${[...cycle, node.id].join(' → ')}.` });
        }
        return;
      }
      if (seen.has(at)) return;
      seen.add(at);
      at = parentOf.get(at);
    }
  });
});

export const CardContent = z.discriminatedUnion('type', [
  KpiContent,
  MarkdownContent,
  TableContent,
  ListContent,
  StatusContent,
  ProgressContent,
  ChartContent,
  MetadataContent,
  CodeContent,
  AlertContent,
  TimelineContent,
  MathContent,
  GaugeContent,
  LogContent,
  KanbanContent,
  FigureContent,
  PromptContent,
  QuizContent,
  TreeContent,
]);

export const CardInput = obj({
  id: Id.describe('Stable id: putting a card with an existing id replaces it in place.'),
  title: z.string().min(1).max(120),
  subtitle: z.string().max(200).optional(),
  section: Id.optional().describe('Id of a section declared in "sections" of board_apply or board_configure; cards without one go to the top of the board.'),
  span: z.number().int().min(1).max(12).optional().describe(`Width in grid columns (board has 12 by default). Default ${CARD_DEFAULTS.span}. Every card takes the full width on narrow screens.`),
  size: z.enum(['sm', 'md', 'lg']).optional().describe(`Height hint for charts and long content. Default ${CARD_DEFAULTS.size}.`),
  tone: Tone.optional().describe('Overall state of the card, shown as a colored dot next to the title.'),
  source: z.string().max(200).optional().describe('Where the data comes from (command, file, URL), shown in the card footer.'),
  staleAfter: z
    .number()
    .int()
    .min(10)
    .max(2_592_000)
    .optional()
    .describe('Seconds after the last update past which the card is marked stale (10 s to 30 days). Set it on live data that a forgotten refresh would leave silently wrong.'),
  owner: Id.optional().describe('Who maintains the card (an agent or a person), shown in the footer; with "as", writes by others are refused unless forced.'),
  detail: obj({
    board: Id.describe('Board holding the details.'),
    card: Id.optional().describe('Card to scroll to on that board.'),
  })
    .optional()
    .describe('Drill-down link: the card shows "Détails →" to another board (or a card on it).'),
  group: Id.optional().describe('Cards of the same section sharing a group render as one block with a tab per card.'),
  content: CardContent,
});

export const Card = CardInput.extend({ updatedAt: z.string() });

export const SectionDef = obj({
  id: Id,
  title: z.string().min(1).max(120),
  description: z.string().max(300).optional(),
});

/** Board-level settings, shared by board_configure and the stored board so their limits cannot drift. */
export const BoardSettings = obj({
  title: z.string().min(1).max(120),
  subtitle: z.string().max(300).optional(),
  columns: z.number().int().min(1).max(12).describe('Grid columns, default 12. Card spans are relative to this.'),
  sections: z.array(SectionDef).max(30).describe('Ordered sections (groups of cards with a heading).'),
  present: obj({
    section: Id.optional().describe('Section shown full screen; omit to show the whole board.'),
    follow: z.boolean().optional().describe('Open pages follow the presented section as it changes.'),
  })
    .optional()
    .describe('Presentation mode driven by Claude: open pages show the given section.'),
});

export const Board = BoardSettings.extend({
  id: Id,
  cards: z.array(Card).max(200),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int(),
}).superRefine((board, ctx) => {
  // Ids are how every tool addresses cards and sections; a duplicate would make one unreachable.
  const cards = duplicates(board.cards.map((c) => c.id));
  if (cards.length) ctx.addIssue({ code: 'custom', path: ['cards'], message: `Duplicate card ids: ${cards.join(', ')}.` });
  const sections = duplicates(board.sections.map((s) => s.id));
  if (sections.length) ctx.addIssue({ code: 'custom', path: ['sections'], message: `Duplicate section ids: ${sections.join(', ')}.` });
  const presented = board.present?.section;
  if (presented !== undefined && !board.sections.some((s) => s.id === presented)) {
    ctx.addIssue({ code: 'custom', path: ['present', 'section'], message: `Unknown section "${presented}" (sections: ${board.sections.map((s) => s.id).join(', ') || 'none'}).` });
  }
});

/** A user acknowledgement of a card or of one item in it (an alert, a status line, an error log line); kept out of the board. */
export const FeedbackInput = obj({
  card: Id,
  item: z.string().min(1).max(200).optional().describe('Which item of the card: a status label or a log line key; omitted for the whole card.'),
  kind: z.literal('ack'),
});
export const Feedback = FeedbackInput.extend({ at: z.string() });

/** Every content type, read from the union so descriptions never list a stale set. */
export const CARD_TYPES = CardContent.options.map((o) => o.shape.type.value);

export type ToneT = z.infer<typeof Tone>;
export type StatusT = z.infer<typeof Status>;
export type CardContentT = z.infer<typeof CardContent>;
export type CardInputT = z.infer<typeof CardInput>;
export type CardT = z.infer<typeof Card>;
export type SectionT = z.infer<typeof SectionDef>;
export type BoardT = z.infer<typeof Board>;
export type FeedbackT = z.infer<typeof Feedback>;
export type BoardSummary = Pick<BoardT, 'id' | 'title' | 'subtitle' | 'updatedAt'> & { cardCount: number };
