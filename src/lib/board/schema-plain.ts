/**
 * Plain constants and helpers of the card schema, kept free of zod so client components can import them without
 * pulling zod into the browser bundle. schema.ts re-exports every one: server code keeps importing from there.
 * The CLI imports schema.ts under plain Node (type stripping): keep any relative import here with its .ts extension.
 */

/** Board and card ids: lowercase slugs, safe as file names and URL segments. */
/** Exported so the skill's documented rule can be checked against it. */
export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** ID_PATTERN without its anchors, for patterns that embed an id. */
export const ID_SOURCE = '[a-z0-9][a-z0-9_-]{0,63}';
/** Links between cards and boards, written by id so they survive a rename of the page URL scheme. */
export const CARD_LINK = new RegExp(`^card:(${ID_SOURCE})$`);
export const BOARD_LINK = new RegExp(`^board:(${ID_SOURCE})(?:#(${ID_SOURCE}))?$`);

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

/** Milliseconds of an ISO date or date-time, or null for free text such as "J-3". */
export function isoTime(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(value)) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

export const PROMPT_TEXT_MAX = 2000;

/** The prompt field properties checkPromptAnswer reads; schema.ts checks that its PromptField matches this shape. */
export type PromptFieldShape = {
  id: string;
  kind: 'choice' | 'checkbox' | 'text' | 'number';
  label: string;
  options?: string[] | undefined;
  multiple?: boolean | undefined;
  min?: number | undefined;
  max?: number | undefined;
  required?: boolean | undefined;
};

/**
 * Checks answer values against a prompt's fields and returns one readable message per problem (empty when valid).
 * Shared by the answer route and the form, so the browser refuses exactly what the server would.
 */
export function checkPromptAnswer(fields: readonly PromptFieldShape[], values: Record<string, unknown>): string[] {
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
