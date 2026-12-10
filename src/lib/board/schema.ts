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
        href: z
          .string()
          .max(2048)
          .regex(/^(https?:\/\/|\/(?!\/)|#)/i, 'Use an http(s) URL, a /path or a #anchor.')
          .optional(),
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
]);

export const CardInput = obj({
  id: Id.describe('Stable id: putting a card with an existing id replaces it in place.'),
  title: z.string().min(1).max(120),
  subtitle: z.string().max(200).optional(),
  section: Id.optional().describe('Id of a section declared with board_configure; cards without one go to the top of the board.'),
  span: z.number().int().min(1).max(12).optional().describe(`Width in grid columns (board has 12 by default). Default ${CARD_DEFAULTS.span}. Every card takes the full width on narrow screens.`),
  size: z.enum(['sm', 'md', 'lg']).optional().describe(`Height hint for charts and long content. Default ${CARD_DEFAULTS.size}.`),
  tone: Tone.optional().describe('Overall state of the card, shown as a colored dot next to the title.'),
  source: z.string().max(200).optional().describe('Where the data comes from (command, file, URL), shown in the card footer.'),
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

const duplicates = (ids: string[]) => [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];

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
