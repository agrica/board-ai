import * as z from 'zod';

/** Board and card ids: lowercase slugs, safe as file names and URL segments. */
export const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'Use 1-64 lowercase letters, digits, "-" or "_", starting with a letter or digit.');

export const Tone = z.enum(['neutral', 'info', 'success', 'warning', 'error']);
export const Status = z.enum(['ok', 'warning', 'error', 'info', 'unknown']);
const Cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const KpiContent = z.object({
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

export const MarkdownContent = z.object({
  type: z.literal('markdown'),
  markdown: z.string().max(50_000),
});

export const TableContent = z.object({
  type: z.literal('table'),
  columns: z
    .array(
      z.object({
        key: z.string(),
        header: z.string(),
        align: z.enum(['start', 'center', 'end']).optional(),
        format: z.enum(['text', 'number', 'percent', 'date', 'status']).optional().describe('"status" renders ok|warning|error|info|unknown as a colored dot.'),
      }),
    )
    .min(1)
    .max(20),
  rows: z.array(z.record(z.string(), Cell)).max(1000),
  density: z.enum(['compact', 'balanced', 'spacious']).optional(),
});

export const ListContent = z.object({
  type: z.literal('list'),
  items: z
    .array(
      z.object({
        label: z.string(),
        description: z.string().optional(),
        meta: z.string().optional().describe('Short trailing text, e.g. an owner or a date.'),
        status: Status.optional(),
        href: z.string().optional(),
      }),
    )
    .max(200),
  ordered: z.boolean().optional(),
});

export const StatusContent = z.object({
  type: z.literal('status'),
  items: z
    .array(
      z.object({
        label: z.string(),
        status: Status,
        detail: z.string().optional(),
        updatedAt: z.string().optional().describe('ISO date-time of the last check.'),
      }),
    )
    .max(200),
});

export const ProgressContent = z.object({
  type: z.literal('progress'),
  items: z
    .array(
      z.object({
        label: z.string(),
        value: z.number(),
        max: z.number().positive().optional(),
        status: Status.optional(),
        valueLabel: z.string().optional().describe('Overrides the default percentage label, e.g. "42 / 60".'),
      }),
    )
    .max(50),
});

export const ChartContent = z.object({
  type: z.literal('chart'),
  kind: z.enum(['line', 'area', 'bar', 'pie']),
  x: z.string().describe('Key of the category / x-axis field in each data row (for pie: the slice name).'),
  series: z
    .array(z.object({ key: z.string(), label: z.string().optional() }))
    .min(1)
    .max(10)
    .describe('Numeric fields to plot (for pie: exactly one).'),
  data: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).max(2000),
  stacked: z.boolean().optional(),
  unit: z.string().max(16).optional(),
});

export const MetadataContent = z.object({
  type: z.literal('metadata'),
  items: z.array(z.object({ label: z.string(), value: z.string() })).max(100),
  columns: z.number().int().min(1).max(4).optional(),
});

export const CodeContent = z.object({
  type: z.literal('code'),
  code: z.string().max(50_000),
  language: z.string().optional(),
  filename: z.string().optional(),
});

export const AlertContent = z.object({
  type: z.literal('alert'),
  status: z.enum(['info', 'success', 'warning', 'error']),
  message: z.string(),
  description: z.string().optional(),
});

export const TimelineContent = z.object({
  type: z.literal('timeline'),
  events: z
    .array(
      z.object({
        time: z.string().describe('ISO date-time, or free text such as "J-3".'),
        label: z.string(),
        description: z.string().optional(),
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

export const CardInput = z.object({
  id: Id.describe('Stable id: putting a card with an existing id replaces it in place.'),
  title: z.string().min(1).max(120),
  subtitle: z.string().max(200).optional(),
  section: Id.optional().describe('Id of a section declared with board_configure; cards without one go to the top of the board.'),
  span: z.number().int().min(1).max(12).optional().describe('Width in grid columns (board has 12 by default). Default 4.'),
  size: z.enum(['sm', 'md', 'lg']).optional().describe('Height hint for charts and long content. Default md.'),
  tone: Tone.optional().describe('Overall state of the card, shown as a colored dot next to the title.'),
  source: z.string().max(200).optional().describe('Where the data comes from (command, file, URL), shown in the card footer.'),
  content: CardContent,
});

export const Card = CardInput.extend({ updatedAt: z.string() });

export const SectionDef = z.object({
  id: Id,
  title: z.string().min(1).max(120),
  description: z.string().max(300).optional(),
});

export const Board = z.object({
  id: Id,
  title: z.string(),
  subtitle: z.string().optional(),
  columns: z.number().int().min(1).max(12),
  sections: z.array(SectionDef),
  cards: z.array(Card),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int(),
});

export type ToneT = z.infer<typeof Tone>;
export type StatusT = z.infer<typeof Status>;
export type CardContentT = z.infer<typeof CardContent>;
export type CardInputT = z.infer<typeof CardInput>;
export type CardT = z.infer<typeof Card>;
export type SectionT = z.infer<typeof SectionDef>;
export type BoardT = z.infer<typeof Board>;
export type BoardSummary = Pick<BoardT, 'id' | 'title' | 'subtitle' | 'updatedAt'> & { cardCount: number };
