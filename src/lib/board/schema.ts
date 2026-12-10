import * as z from 'zod';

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
const Href = z
  .string()
  .max(2048)
  .regex(/^(https?:\/\/|\/(?!\/)|#)/i, 'Use an http(s) URL, a /path or a #anchor.');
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

export const ChartContent = obj({
  type: z.literal('chart'),
  kind: z.enum(['line', 'area', 'bar', 'pie']),
  x: z.string().max(64).describe('Key of the category / x-axis field in each data row (for pie: the slice name).'),
  series: z
    .array(obj({ key: z.string().max(64), label: z.string().max(120).optional() }))
    .min(1)
    .max(10)
    .describe('Numeric fields to plot (for pie: exactly one).'),
  data: z.array(z.record(z.string(), z.union([z.string().max(200), z.number(), z.null()]))).max(2000),
  stacked: z.boolean().optional(),
  unit: z.string().max(16).optional(),
}).superRefine((chart, ctx) => {
  // A key that matches no row draws an empty chart while the call succeeds: say so instead.
  if (chart.kind === 'pie' && chart.series.length !== 1) {
    ctx.addIssue({ code: 'custom', path: ['series'], message: `A pie chart takes exactly one series (got ${chart.series.length}).` });
  }
  if (chart.data.length === 0) return;
  const present = new Set(chart.data.flatMap((row) => Object.keys(row)));
  const found = [...present].join(', ');
  if (!present.has(chart.x)) ctx.addIssue({ code: 'custom', path: ['x'], message: `No data row has the key "${chart.x}" (keys: ${found}).` });
  chart.series.forEach((s, i) => {
    if (!present.has(s.key)) ctx.addIssue({ code: 'custom', path: ['series', i, 'key'], message: `No data row has the key "${s.key}" (keys: ${found}).` });
  });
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
const ShapeColor = z.union([z.number().int().min(0).max(9), Status]).optional();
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
]);

export const FigureContent = obj({
  type: z.literal('figure'),
  view: obj({
    xMin: z.number(),
    xMax: z.number(),
    yMin: z.number(),
    yMax: z.number(),
    grid: z.boolean().optional().describe('Draw a light grid at round steps.'),
    axes: z.boolean().optional().describe('Draw the x and y axes through 0 with a few tick labels.'),
    equalAspect: z.boolean().optional().describe('One unit has the same length on both axes, so circles stay round.'),
  }),
  shapes: z.array(FigureShape).max(200),
  description: z.string().max(300).optional().describe('What the figure shows, read by screen readers.'),
}).superRefine((figure, ctx) => {
  const { xMin, xMax, yMin, yMax } = figure.view;
  if (xMin >= xMax) ctx.addIssue({ code: 'custom', path: ['view', 'xMax'], message: `xMax (${xMax}) must be greater than xMin (${xMin}).` });
  if (yMin >= yMax) ctx.addIssue({ code: 'custom', path: ['view', 'yMax'], message: `yMax (${yMax}) must be greater than yMin (${yMin}).` });
  let points = 0;
  figure.shapes.forEach((shape, i) => {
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

export const TimelineContent = obj({
  type: z.literal('timeline'),
  events: z
    .array(
      obj({
        time: z.string().max(64).describe('ISO date-time, or free text such as "J-3".'),
        label: z.string().max(200),
        description: z.string().max(1000).optional(),
        status: Status.optional(),
      }),
    )
    .max(200),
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
});

/** Every content type, read from the union so descriptions never list a stale set. */
export const CARD_TYPES = CardContent.options.map((o) => o.shape.type.value);

export type ToneT = z.infer<typeof Tone>;
export type StatusT = z.infer<typeof Status>;
export type CardTypeT = CardContentT['type'];
export type CardContentT = z.infer<typeof CardContent>;
export type CardInputT = z.infer<typeof CardInput>;
export type CardT = z.infer<typeof Card>;
export type SectionT = z.infer<typeof SectionDef>;
export type BoardT = z.infer<typeof Board>;
export type BoardSummary = Pick<BoardT, 'id' | 'title' | 'subtitle' | 'updatedAt'> & { cardCount: number };
