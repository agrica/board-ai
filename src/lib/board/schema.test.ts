import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Board, CardContent, CardInput, Id } from './schema';

const card = (content: unknown, extra: Record<string, unknown> = {}) => ({ id: 'c1', title: 'Card', content, ...extra });

describe('Id', () => {
  it.each(['main', 'build-status', 'a1_b2', '0'])('accepts %s', (id) => {
    expect(Id.safeParse(id).success).toBe(true);
  });

  it.each(['', 'Main', '-start', 'with space', '../etc', 'a'.repeat(65), 'é'])('rejects %j', (id) => {
    expect(Id.safeParse(id).success).toBe(false);
  });
});

describe('CardInput', () => {
  it('accepts a minimal kpi card and keeps optional fields optional', () => {
    const parsed = CardInput.parse(card({ type: 'kpi', value: 42 }));
    expect(parsed.span).toBeUndefined();
    expect(parsed.content).toEqual({ type: 'kpi', value: 42 });
  });

  it('rejects an unknown content type', () => {
    expect(CardInput.safeParse(card({ type: 'gauge', value: 1 })).success).toBe(false);
  });

  it.each([0, 13, 2.5])('rejects span %s', (span) => {
    expect(CardInput.safeParse(card({ type: 'markdown', markdown: 'x' }, { span })).success).toBe(false);
  });

  it('rejects a table without columns', () => {
    expect(CardInput.safeParse(card({ type: 'table', columns: [], rows: [] })).success).toBe(false);
  });

  it('rejects an invalid status value', () => {
    expect(CardInput.safeParse(card({ type: 'status', items: [{ label: 'api', status: 'green' }] })).success).toBe(false);
  });
});

describe('Board', () => {
  it('requires the server-managed fields', () => {
    expect(Board.safeParse({ id: 'main', title: 'Main', columns: 12, sections: [], cards: [] }).success).toBe(false);
  });
});

describe('skill documentation', () => {
  it('every content example in references/card-types.md is valid', async () => {
    const doc = await readFile(path.join(process.cwd(), 'skills/board-display/references/card-types.md'), 'utf8');
    const blocks = [...doc.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]!.trim()).filter((b) => b.startsWith('{ "type"'));
    expect(blocks.length).toBeGreaterThanOrEqual(11);
    const types = new Set<string>();
    for (const block of blocks) {
      const result = CardContent.safeParse(JSON.parse(block));
      expect(result.success, `invalid example: ${block.slice(0, 80)}`).toBe(true);
      if (result.success) types.add(result.data.type);
    }
    expect([...types].toSorted()).toEqual(['alert', 'chart', 'code', 'kpi', 'list', 'markdown', 'metadata', 'progress', 'status', 'table', 'timeline']);
  });
});
