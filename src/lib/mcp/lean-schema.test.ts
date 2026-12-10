import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { Id, ID_PATTERN } from '@/lib/board/schema';
import { lean, slimJsonSchema } from './lean-schema';

const jsonOf = (schema: z.ZodType) =>
  (schema['~standard'] as unknown as { jsonSchema: { input: (p: unknown) => Record<string, unknown> } }).jsonSchema.input({ target: 'draft-2020-12' });

describe('lean tool schemas', () => {
  const schema = z.strictObject({
    board: Id.describe('Board id.'),
    at: z.iso.datetime({ offset: true }).optional(),
    count: z.number().int(),
    tone: z.string().nullable().optional().describe('tone null removes it.'),
    section: z.string().nullable().optional().describe('Where it goes. null removes it.'),
    extra: z.record(z.string(), z.unknown()).optional(),
  });

  it('advertises a smaller JSON Schema without the repeated noise', () => {
    const full = jsonOf(schema);
    const slim = jsonOf(lean(schema));
    expect(JSON.stringify(full)).toContain(ID_PATTERN.source.replaceAll('\\', '\\\\'));
    expect(slim).not.toHaveProperty('$schema');
    expect(slim).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        board: { type: 'string', description: 'Board id.' },
        at: { type: 'string', format: 'date-time' },
        count: { type: 'integer' },
        section: { description: 'Where it goes.' },
        extra: { type: 'object' },
      },
    });
    const props = slim.properties as Record<string, Record<string, unknown>>;
    expect(props.board).not.toHaveProperty('pattern');
    expect(props.at).not.toHaveProperty('pattern');
    expect(props.count).not.toHaveProperty('maximum');
    expect(props.tone).not.toHaveProperty('description');
    expect(props.extra).not.toHaveProperty('propertyNames');
    expect(JSON.stringify(slim).length).toBeLessThan(JSON.stringify(full).length / 2);
  });

  it('keeps validating with the full zod schema', () => {
    const leaned = lean(schema);
    expect(leaned.safeParse({ board: 'Bad Id', count: 1 }).success).toBe(false);
    expect(leaned.safeParse({ board: 'ok', count: 1, at: 'yesterday' }).success).toBe(false);
    expect(leaned.safeParse({ board: 'ok', count: 1, nope: true }).success).toBe(false);
    expect(leaned.safeParse({ board: 'ok', count: 1, at: '2026-01-01T00:00:00Z' }).success).toBe(true);
    const std = leaned['~standard'];
    expect(std.validate({ board: 'Bad Id', count: 1 })).toHaveProperty('issues');
  });

  it('leaves other values and a schema without JSON Schema support alone', () => {
    expect(slimJsonSchema({ pattern: '^x$', minimum: 0, items: [{ maximum: 3 }] })).toEqual({ pattern: '^x$', minimum: 0, items: [{ maximum: 3 }] });
    const bare = { '~standard': { version: 1, vendor: 'x', validate: () => ({ value: 1 }) } } as unknown as z.ZodType;
    expect(lean(bare)).toBe(bare);
  });
});
