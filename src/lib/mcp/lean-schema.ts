import type * as z from 'zod';
import { ID_PATTERN } from '@/lib/board/schema';

/**
 * Smaller JSON Schemas for tools/list, which every session pays before its first call. Only what a
 * tool advertises changes: the handlers still validate with the zod schema, so nothing is accepted
 * that was refused before. Dropped: $schema, the id pattern (repeated ~60 times; the server
 * instructions state it once), the datetime regex next to format: date-time, the safe-integer
 * bounds zod adds to every int, the {type: string} propertyNames of records, and the generated
 * "<field> null removes it." descriptions of patch fields (the patch tool description says it once).
 */

type Json = unknown;
const NULL_REMOVES = ' null removes it.';

function slimNode(node: Json, key?: string): Json {
  if (Array.isArray(node)) return node.map((item) => slimNode(item));
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, Json> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '$schema') continue;
    if (k === 'pattern' && (v === ID_PATTERN.source || (node as { format?: unknown }).format === 'date-time')) continue;
    if ((k === 'maximum' && v === Number.MAX_SAFE_INTEGER) || (k === 'minimum' && v === Number.MIN_SAFE_INTEGER)) continue;
    if (k === 'propertyNames' && JSON.stringify(v) === '{"type":"string"}') continue;
    if (k === 'description' && typeof v === 'string' && v.endsWith(NULL_REMOVES)) {
      const rest = v.slice(0, -NULL_REMOVES.length);
      if (rest !== key && rest) out[k] = rest;
      continue;
    }
    out[k] = k === 'properties' && v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, slimNode(sub, name)])) : slimNode(v);
  }
  return out;
}

/** The JSON Schema with the advertised-only noise removed (see the module comment). */
export function slimJsonSchema<T>(schema: T): T {
  return slimNode(schema) as T;
}

type JsonSchemaMethod = (params: unknown) => Record<string, unknown>;
type StandardWithJson = { jsonSchema?: { input: JsonSchemaMethod; output: JsonSchemaMethod } } & Record<string, unknown>;

/**
 * The same zod schema (parsing, types and validation unchanged, through the prototype) whose
 * Standard JSON Schema conversion, which the MCP SDK uses for tools/list, returns the slim form.
 */
export function lean<S extends z.ZodType>(schema: S): S {
  const std = schema['~standard'] as unknown as StandardWithJson;
  const json = std.jsonSchema;
  if (!json) return schema;
  const slim: StandardWithJson = {
    ...std,
    jsonSchema: { input: (params) => slimJsonSchema(json.input(params)), output: (params) => slimJsonSchema(json.output(params)) },
  };
  return Object.create(schema, { '~standard': { value: slim, enumerable: false } }) as S;
}
