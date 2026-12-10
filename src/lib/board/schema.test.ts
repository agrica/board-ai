import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Board, CARD_TYPES, CardContent, CardInput, Id } from './schema';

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
    expect(CardInput.safeParse(card({ type: 'speedometer', value: 1 })).success).toBe(false);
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

describe('strict fields', () => {
  it('rejects an unknown card or content field', () => {
    expect(CardInput.safeParse(card({ type: 'kpi', value: 1 }, { color: 'red' })).success).toBe(false);
    expect(CardInput.safeParse(card({ type: 'kpi', value: 1, trend: 'up' })).success).toBe(false);
  });

  it.each(['javascript:alert(1)', 'file:///etc/passwd', '//evil.example'])('rejects the list link %s', (href) => {
    expect(CardInput.safeParse(card({ type: 'list', items: [{ label: 'x', href }] })).success).toBe(false);
  });

  it.each(['https://example.com', '/b/main', '#top'])('accepts the list link %s', (href) => {
    expect(CardInput.safeParse(card({ type: 'list', items: [{ label: 'x', href }] })).success).toBe(true);
  });
});

const chart = (extra: Record<string, unknown>) => card({ type: 'chart', kind: 'line', x: 'day', series: [{ key: 'v' }], data: [{ day: 'lun', v: 1 }], ...extra });

describe('chart', () => {
  it('accepts keys present in the data', () => {
    expect(CardInput.safeParse(chart({})).success).toBe(true);
  });

  it('names a key missing from every row', () => {
    const result = CardInput.safeParse(chart({ x: 'date' }));
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('"date"');
  });

  it('requires exactly one series for a pie', () => {
    const result = CardInput.safeParse(chart({ kind: 'pie', series: [{ key: 'v' }, { key: 'v' }] }));
    expect(result.error?.issues[0]?.message).toContain('exactly one series');
  });
});

const issue = (value: unknown) => {
  const result = CardInput.safeParse(card(value));
  return result.success ? null : result.error.issues.map((i) => i.message).join(' | ');
};

describe('staleAfter', () => {
  it.each([10, 900, 2_592_000])('accepts %s seconds', (staleAfter) => {
    expect(CardInput.safeParse(card({ type: 'kpi', value: 1 }, { staleAfter })).success).toBe(true);
  });

  it.each([9, 2_592_001, 30.5, -1])('rejects %s seconds', (staleAfter) => {
    expect(CardInput.safeParse(card({ type: 'kpi', value: 1 }, { staleAfter })).success).toBe(false);
  });
});

describe('code options', () => {
  it('accepts diff, line numbers, a start line and highlighted lines', () => {
    expect(issue({ type: 'code', code: '+a', diff: true, lineNumbers: true, startLine: 40, highlightLines: [40, 41] })).toBeNull();
  });

  it.each([{ startLine: 0 }, { highlightLines: [0] }, { highlightLines: [1.5] }, { highlightLines: Array.from({ length: 501 }, (_, i) => i + 1) }])(
    'rejects %j',
    (extra) => {
      expect(issue({ type: 'code', code: 'x', ...extra })).not.toBeNull();
    },
  );
});

describe('math', () => {
  it('accepts a formula with a caption and rejects an empty one', () => {
    expect(issue({ type: 'math', latex: 'e^{i\\pi}+1=0', caption: 'Euler' })).toBeNull();
    expect(issue({ type: 'math', latex: '' })).not.toBeNull();
    expect(issue({ type: 'math', latex: 'x'.repeat(5001) })).not.toBeNull();
  });
});

const gauge = (item: Record<string, unknown>) => ({ type: 'gauge', items: [{ label: 'CPU', value: 50, ...item }] });

describe('gauge', () => {
  it('accepts defaults and ascending thresholds', () => {
    expect(issue(gauge({}))).toBeNull();
    expect(issue(gauge({ min: -10, max: 10, thresholds: [{ at: -10, status: 'ok' }, { at: 5, status: 'error' }] }))).toBeNull();
  });

  it('requires min below max, counting the defaults', () => {
    expect(issue(gauge({ min: 5, max: 5 }))).toContain('greater than min');
    expect(issue(gauge({ min: 100 }))).toContain('max (100) must be greater than min (100)');
  });

  it('requires strictly ascending thresholds', () => {
    expect(issue(gauge({ thresholds: [{ at: 50, status: 'ok' }, { at: 50, status: 'error' }] }))).toContain('strictly ascending');
  });

  it('takes at most 6 gauges', () => {
    expect(issue({ type: 'gauge', items: Array.from({ length: 7 }, () => ({ label: 'x', value: 1 })) })).not.toBeNull();
  });
});

describe('log', () => {
  it('accepts levels and times and rejects an unknown level', () => {
    expect(issue({ type: 'log', follow: true, lines: [{ text: 'ok', level: 'warn', time: '09:00' }] })).toBeNull();
    expect(issue({ type: 'log', lines: [{ text: 'x', level: 'fatal' }] })).not.toBeNull();
  });

  it('caps the line count', () => {
    expect(issue({ type: 'log', lines: Array.from({ length: 2001 }, () => ({ text: 'x' })) })).not.toBeNull();
  });
});

describe('kanban', () => {
  const columns = [{ id: 'todo', label: 'À faire' }, { id: 'done', label: 'Fait' }];

  it('accepts items in known columns', () => {
    expect(issue({ type: 'kanban', columns, items: [{ label: 'A', column: 'todo', href: '/x' }] })).toBeNull();
  });

  it('names an unknown column and lists the known ones', () => {
    expect(issue({ type: 'kanban', columns, items: [{ label: 'A', column: 'doing' }] })).toBe('Unknown column "doing" (columns: todo, done).');
  });

  it('rejects duplicate column ids, too few or too many columns and unsafe links', () => {
    expect(issue({ type: 'kanban', columns: [columns[0], columns[0]], items: [] })).toContain('Duplicate column ids: todo');
    expect(issue({ type: 'kanban', columns: [columns[0]], items: [] })).not.toBeNull();
    expect(issue({ type: 'kanban', columns: Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, label: 'C' })), items: [] })).not.toBeNull();
    expect(issue({ type: 'kanban', columns, items: [{ label: 'A', column: 'todo', href: 'javascript:alert(1)' }] })).not.toBeNull();
  });
});

describe('figure', () => {
  const view = { xMin: 0, xMax: 10, yMin: 0, yMax: 5 };
  const figure = (shapes: unknown[], extra: Record<string, unknown> = {}) => ({ type: 'figure', view, shapes, ...extra });

  it('accepts every shape kind', () => {
    const shapes = [
      { kind: 'point', x: 1, y: 1, label: 'A', color: 2 },
      { kind: 'segment', from: [0, 0], to: [1, 1], dashed: true },
      { kind: 'vector', from: [0, 0], to: [2, 1], color: 'error' },
      { kind: 'line', through: [[0, 0], [1, 2]] },
      { kind: 'circle', center: [5, 2], r: 1, fill: true },
      { kind: 'polygon', points: [[0, 0], [1, 0], [0, 1]] },
      { kind: 'polyline', points: [[0, 0], [1, 1]] },
      { kind: 'text', x: 2, y: 2, text: 'O' },
    ];
    expect(issue(figure(shapes))).toBeNull();
  });

  it('rejects an empty view range', () => {
    expect(issue({ type: 'figure', view: { ...view, xMax: 0 }, shapes: [] })).toContain('xMax (0) must be greater than xMin (0)');
    expect(issue({ type: 'figure', view: { ...view, yMin: 6 }, shapes: [] })).toContain('yMax (5) must be greater than yMin (6)');
  });

  it.each([
    ['a free CSS color', { kind: 'point', x: 1, y: 1, color: '#ff0000' }],
    ['a palette index out of range', { kind: 'point', x: 1, y: 1, color: 10 }],
    ['an unknown kind', { kind: 'arc', x: 1, y: 1 }],
    ['an unknown field', { kind: 'point', x: 1, y: 1, onclick: 'x' }],
    ['a zero radius', { kind: 'circle', center: [0, 0], r: 0 }],
    ['a two-point polygon', { kind: 'polygon', points: [[0, 0], [1, 1]] }],
    ['a three-number coordinate', { kind: 'segment', from: [0, 0, 0], to: [1, 1] }],
    ['an infinite coordinate', { kind: 'point', x: Number.POSITIVE_INFINITY, y: 0 }],
  ])('rejects %s', (_, shape) => {
    expect(issue(figure([shape]))).not.toBeNull();
  });

  it('rejects a line through one repeated point', () => {
    expect(issue(figure([{ kind: 'line', through: [[1, 1], [1, 1]] }]))).toBe('A line needs two distinct points.');
  });

  it('caps the shapes and the total point count', () => {
    expect(issue(figure(Array.from({ length: 201 }, () => ({ kind: 'point', x: 0, y: 0 }))))).not.toBeNull();
    const big = { kind: 'polyline', points: Array.from({ length: 2000 }, (_, i) => [i, 0]) };
    expect(issue(figure(Array.from({ length: 6 }, () => big)))).toContain('the limit is 10000');
  });
});

describe('Board', () => {
  it('rejects duplicate card ids', () => {
    const at = '2026-01-01T00:00:00Z';
    const c = { ...card({ type: 'markdown', markdown: 'x' }), updatedAt: at };
    const result = Board.safeParse({ id: 'main', title: 'Main', columns: 12, sections: [], cards: [c, c], createdAt: at, updatedAt: at, version: 1 });
    expect(result.error?.issues[0]?.message).toContain('Duplicate card ids: c1');
  });

  it('requires the server-managed fields', () => {
    expect(Board.safeParse({ id: 'main', title: 'Main', columns: 12, sections: [], cards: [] }).success).toBe(false);
  });
});

describe('skill documentation', () => {
  it('every content example in references/card-types.md is valid', async () => {
    const doc = await readFile(path.join(process.cwd(), 'skills/board-display/references/card-types.md'), 'utf8');
    const blocks = [...doc.matchAll(/```json\r?\n([\s\S]*?)```/g)].map((m) => m[1]!.trim()).filter((b) => b.startsWith('{ "type"'));
    expect(blocks.length).toBeGreaterThanOrEqual(16);
    const types = new Set<string>();
    for (const block of blocks) {
      const result = CardContent.safeParse(JSON.parse(block));
      expect(result.success, `invalid example: ${block.slice(0, 80)}`).toBe(true);
      if (result.success) types.add(result.data.type);
    }
    expect([...types].toSorted()).toEqual(['alert', 'chart', 'code', 'figure', 'gauge', 'kanban', 'kpi', 'list', 'log', 'markdown', 'math', 'metadata', 'progress', 'status', 'table', 'timeline']);
    expect([...types].toSorted()).toEqual(CARD_TYPES.toSorted());
  });
});
