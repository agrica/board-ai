import * as z from 'zod';
import { CardContent, CardInput, type CardInputT } from './schema';

/**
 * Partial card updates: envelope fields, a shallow content merge, and in-place edits of content
 * arrays (append a log line, upsert a table row by key...) so live boards never resend a card.
 */

export class PatchError extends Error {}

export const ARRAY_OPS = ['append', 'prepend', 'upsert', 'remove'] as const;

export const ArrayOp = z.strictObject({
  op: z.enum(ARRAY_OPS),
  path: z.string().min(1).max(64).describe('Top-level array field of the card content, e.g. rows, items, events, data, sparkline, lines.'),
  values: z.array(z.unknown()).max(2000).describe('Elements to add, or (for remove) elements or key values to drop.'),
  key: z.string().min(1).max(64).optional().describe('Field that identifies an element: required by upsert; remove matches it against values.'),
  keep: z.number().int().min(1).max(10_000).optional().describe('After append keep the last N elements, after prepend the first N.'),
});
export type ArrayOpT = z.infer<typeof ArrayOp>;

type Envelope = Omit<CardInputT, 'id' | 'content'>;
/** null on an optional field (or on a content key) removes it: JSON has no undefined. */
export type CardFieldsPatch = { [K in keyof Envelope]?: Envelope[K] | null };
export type CardPatch = CardFieldsPatch & { content?: Record<string, unknown>; ops?: ArrayOpT[] };
export type CardPatchOp = CardPatch & { card: string };

const unwrap = (schema: z.ZodType): z.ZodType => {
  let current = schema;
  for (;;) {
    const inner = (current.def as { innerType?: z.ZodType }).innerType;
    if (!inner) return current;
    current = inner;
  }
};

/**
 * Patchable envelope fields, read from CardInput so a field added there (staleAfter...) is
 * patchable without touching this file. Optional fields accept null to remove them.
 */
export const patchFieldsShape: Record<string, z.ZodType> = Object.fromEntries(
  Object.entries(CardInput.shape)
    .filter(([key]) => key !== 'id' && key !== 'content')
    .map(([key, schema]) => {
      const field = schema as z.ZodType;
      const optional = field instanceof z.ZodOptional;
      const base = optional ? (field as z.ZodOptional<z.ZodType>).unwrap() : field;
      return [key, optional ? base.nullable().optional().describe(`${base.description ?? key} null removes it.`) : base.optional()];
    }),
);

export const contentPatchSchema = z
  .record(z.string(), z.unknown())
  .optional()
  .describe('Fields merged into the card content (same schema as its type); a null value removes that field. Arrays given here replace the whole array.');

export const cardPatchShape = {
  ...patchFieldsShape,
  content: contentPatchSchema,
  ops: z.array(ArrayOp).max(50).optional().describe('Array edits applied after the content merge, in order.'),
};

/** Top-level array fields of each content type, read from the schema. */
export function arrayFields(type: string): string[] {
  const option = CardContent.options.find((o) => o.shape.type.value === type);
  if (!option) return [];
  return Object.entries(option.shape as Record<string, z.ZodType>)
    .filter(([, schema]) => unwrap(schema) instanceof z.ZodArray)
    .map(([key]) => key);
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Applies array ops to a content object (mutated in place). Validation of the result is the caller's job. */
export function applyArrayOps(content: Record<string, unknown>, ops: ArrayOpT[]): void {
  const type = String(content.type);
  const allowed = arrayFields(type);
  ops.forEach((op, i) => {
    const where = `ops[${i}] (${op.op} ${op.path})`;
    if (!allowed.includes(op.path)) {
      throw new PatchError(`${where}: "${op.path}" is not an array field of a ${type} card (array fields: ${allowed.join(', ') || 'none'}).`);
    }
    if (op.keep !== undefined && op.op !== 'append' && op.op !== 'prepend') throw new PatchError(`${where}: "keep" only applies to append and prepend.`);
    const current = content[op.path];
    let array = Array.isArray(current) ? [...current] : [];
    const values = op.values;
    switch (op.op) {
      case 'append':
        array.push(...values);
        if (op.keep !== undefined) array = array.slice(-op.keep);
        break;
      case 'prepend':
        array.unshift(...values);
        if (op.keep !== undefined) array = array.slice(0, op.keep);
        break;
      case 'upsert': {
        const key = op.key;
        if (!key) throw new PatchError(`${where}: upsert needs "key", the field that identifies an element (e.g. "id" or "label").`);
        values.forEach((value, j) => {
          if (!isRecord(value) || !(key in value)) throw new PatchError(`${where}: values[${j}] has no "${key}" field to match on.`);
          const index = array.findIndex((el) => isRecord(el) && same(el[key], value[key]));
          if (index >= 0) array[index] = value;
          else array.push(value);
        });
        break;
      }
      case 'remove': {
        const key = op.key;
        if (key) {
          const drop = values.map((v) => (isRecord(v) ? v[key] : v));
          array = array.filter((el) => !(isRecord(el) && drop.some((d) => same(el[key], d))));
        } else {
          array = array.filter((el) => !values.some((v) => same(el, v)));
        }
        break;
      }
    }
    content[op.path] = array;
  });
}

