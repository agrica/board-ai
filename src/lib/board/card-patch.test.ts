import { describe, expect, it } from 'vitest';
import { applyArrayOps, arrayFields, PatchError } from './card-patch';

describe('arrayFields', () => {
  it('reads the array fields of each content type from the schema', () => {
    expect(arrayFields('kpi')).toEqual(['sparkline']);
    expect(arrayFields('table')).toEqual(['columns', 'rows']);
    expect(arrayFields('markdown')).toEqual([]);
    expect(arrayFields('nope')).toEqual([]);
  });
});

describe('applyArrayOps', () => {
  it('applies ops in order on a copy of each array', () => {
    const items = [{ label: 'a' }];
    const content: Record<string, unknown> = { type: 'list', items };
    applyArrayOps(content, [
      { op: 'prepend', path: 'items', values: [{ label: 'z' }] },
      { op: 'upsert', path: 'items', key: 'label', values: [{ label: 'a', meta: 'x' }] },
    ]);
    expect(content.items).toEqual([{ label: 'z' }, { label: 'a', meta: 'x' }]);
    expect(items).toEqual([{ label: 'a' }]);
  });

  it('throws a PatchError naming the op', () => {
    expect(() => applyArrayOps({ type: 'markdown', markdown: '' }, [{ op: 'append', path: 'markdown', values: [] }])).toThrow(PatchError);
    expect(() => applyArrayOps({ type: 'markdown', markdown: '' }, [{ op: 'append', path: 'markdown', values: [] }])).toThrow(
      'ops[0] (append markdown): "markdown" is not an array field of a markdown card (array fields: none).',
    );
  });
});
