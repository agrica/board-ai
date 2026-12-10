import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Board, BoardSettings, CARD_TYPES, CardContent, CardInput, checkPromptAnswer, Feedback, FeedbackInput, figureBounds, Id, isoTime } from './schema';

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
    expect([...types].toSorted()).toEqual(['alert', 'chart', 'code', 'figure', 'gauge', 'kanban', 'kpi', 'list', 'log', 'markdown', 'math', 'metadata', 'progress', 'prompt', 'quiz', 'status', 'table', 'timeline', 'tree']);
    expect([...types].toSorted()).toEqual(CARD_TYPES.toSorted());
  });
});

describe('links between cards and boards', () => {
  it.each(['card:build', 'board:ops', 'board:ops#disk-c', 'HTTPS://example.com'])('accepts %s', (href) => {
    expect(issue({ type: 'list', items: [{ label: 'x', href }] })).toBeNull();
  });

  it.each(['card:', 'card:Build', 'board:ops#', 'board:ops#a#b', 'card:a b', 'cards:x'])('rejects %s', (href) => {
    expect(issue({ type: 'list', items: [{ label: 'x', href }] })).toContain('card:<id>');
  });
});

describe('envelope', () => {
  it('accepts an owner, a drill-down and a group', () => {
    const parsed = CardInput.parse(card({ type: 'kpi', value: 1 }, { owner: 'ci-agent', detail: { board: 'ops', card: 'disk' }, group: 'pipeline' }));
    expect(parsed.detail).toEqual({ board: 'ops', card: 'disk' });
  });

  it.each([{ owner: 'CI Agent' }, { detail: { card: 'x' } }, { detail: { board: 'ops', extra: 1 } }, { group: '' }])('rejects %j', (extra) => {
    expect(CardInput.safeParse(card({ type: 'kpi', value: 1 }, extra)).success).toBe(false);
  });
});

describe('presentation settings', () => {
  const at = '2026-01-01T00:00:00Z';
  const board = (present: unknown) => ({ id: 'main', title: 'Main', columns: 12, sections: [{ id: 'ci', title: 'CI' }], cards: [], createdAt: at, updatedAt: at, version: 1, present });

  it('accepts a known section and follow', () => {
    expect(BoardSettings.safeParse({ title: 'T', columns: 12, sections: [], present: { follow: true } }).success).toBe(true);
    expect(Board.safeParse(board({ section: 'ci', follow: true })).success).toBe(true);
  });

  it('names an unknown presented section', () => {
    expect(Board.safeParse(board({ section: 'ops' })).error?.issues[0]?.message).toBe('Unknown section "ops" (sections: ci).');
  });
});

describe('feedback', () => {
  it('accepts an ack of a card or of an item and stamps it', () => {
    expect(FeedbackInput.safeParse({ card: 'api', kind: 'ack' }).success).toBe(true);
    expect(Feedback.safeParse({ card: 'api', item: 'DB', kind: 'ack', at: '2026-12-10T08:00:00Z' }).success).toBe(true);
  });

  it.each([{ card: 'api', kind: 'like' }, { card: 'api', kind: 'ack', item: '' }, { card: 'api', kind: 'ack', extra: 1 }])('rejects %j', (value) => {
    expect(FeedbackInput.safeParse(value).success).toBe(false);
  });
});

describe('chart options', () => {
  it('accepts annotations, a y range, hidden series and zoom', () => {
    expect(
      issue({
        type: 'chart',
        kind: 'line',
        x: 'day',
        series: [{ key: 'v', hidden: true }],
        data: [{ day: 'lun', v: 1 }],
        yDomain: [0, 100],
        zoom: true,
        annotations: [
          { kind: 'line', axis: 'y', value: 90, label: 'seuil', status: 'error' },
          { kind: 'line', axis: 'x', value: 'lun' },
          { kind: 'band', from: 'lun', to: 'mar' },
          { kind: 'band', axis: 'y', from: 10, to: 20, status: 'ok' },
        ],
      }),
    ).toBeNull();
  });

  it('rejects an inverted y range, a text y position, annotations on a pie and too many annotations', () => {
    const base = { type: 'chart', kind: 'line', x: 'day', series: [{ key: 'v' }], data: [{ day: 'lun', v: 1 }] };
    expect(issue({ ...base, yDomain: [5, 5] })).toContain('min < max');
    expect(issue({ ...base, annotations: [{ kind: 'line', axis: 'y', value: 'haut' }] })).toBe('A y-axis annotation takes a number (got "haut").');
    expect(issue({ ...base, annotations: [{ kind: 'band', axis: 'y', from: 1, to: 'x' }] })).toContain('takes a number');
    expect(issue({ ...base, kind: 'pie', annotations: [{ kind: 'line', axis: 'y', value: 1 }] })).toContain('no value axes');
    expect(issue({ ...base, annotations: Array.from({ length: 21 }, () => ({ kind: 'line', axis: 'y', value: 1 })) })).not.toBeNull();
    expect(issue({ ...base, annotations: [{ kind: 'arrow', axis: 'y', value: 1 }] })).not.toBeNull();
  });
});

describe('chart kinds', () => {
  const tree = [
    { n: 'root', p: '' },
    { n: 'a', p: 'root', v: 2 },
    { n: 'b', p: 'root', v: 3 },
  ];
  const flows = [
    { from: 'A', to: 'B', v: 5 },
    { from: 'B', to: 'C', v: 3 },
  ];

  it('accepts every kind with its own fields', () => {
    const base = { type: 'chart', x: 'x', data: [{ x: 1, y: 2, z: 3, w: 4 }] };
    expect(issue({ ...base, kind: 'composed', stacked: true, series: [{ key: 'y', type: 'bar' }, { key: 'z', type: 'line' }, { key: 'w', type: 'area' }] })).toBeNull();
    expect(issue({ ...base, kind: 'bar', horizontal: true, series: [{ key: 'y' }] })).toBeNull();
    expect(issue({ ...base, kind: 'scatter', sizeKey: 'z', yDomain: [0, 10], annotations: [{ kind: 'line', axis: 'x', value: 1 }], series: [{ key: 'y' }, { key: 'w' }] })).toBeNull();
    for (const kind of ['radar', 'radialBar', 'funnel']) expect(issue({ ...base, kind, series: [{ key: 'y' }] })).toBeNull();
    for (const kind of ['treemap', 'sunburst']) expect(issue({ type: 'chart', kind, x: 'n', parentKey: 'p', series: [{ key: 'v' }], data: tree })).toBeNull();
    expect(issue({ type: 'chart', kind: 'sankey', x: 'from', targetKey: 'to', series: [{ key: 'v' }], data: flows })).toBeNull();
  });

  it('rejects fields that do not apply to the kind', () => {
    const base = { type: 'chart', kind: 'line', x: 'x', series: [{ key: 'y' }], data: [{ x: 'a', y: 1, s: 2 }] };
    expect(issue({ ...base, horizontal: true })).toBe('horizontal applies to bar charts only.');
    expect(issue({ ...base, sizeKey: 's' })).toBe('sizeKey applies to scatter charts only.');
    expect(issue({ ...base, parentKey: 's' })).toContain('treemap and sunburst');
    expect(issue({ ...base, targetKey: 's' })).toBe('targetKey applies to sankey charts only.');
    expect(issue({ ...base, series: [{ key: 'y', type: 'bar' }] })).toContain('composed charts only');
    expect(issue({ ...base, kind: 'radar', zoom: true })).toContain('zoom applies');
    expect(issue({ ...base, kind: 'radar', stacked: true })).toContain('stacked applies');
    expect(issue({ ...base, kind: 'funnel', yDomain: [0, 1] })).toContain('yDomain applies');
    expect(issue({ ...base, kind: 'treemap', series: [{ key: 'y' }, { key: 's' }] })).toBe('A treemap chart takes exactly one series (got 2).');
    expect(issue({ ...base, kind: 'scatter', sizeKey: 'nope' })).toContain('No data row has the key "nope"');
  });

  it('checks scatter x values, hierarchies and flows', () => {
    expect(issue({ type: 'chart', kind: 'scatter', x: 'x', series: [{ key: 'y' }], data: [{ x: 'lun', y: 1 }] })).toContain('plots numbers on x');
    const treemap = (data: unknown[]) => issue({ type: 'chart', kind: 'treemap', x: 'n', parentKey: 'p', series: [{ key: 'v' }], data });
    expect(treemap([...tree, { n: 'c', p: 'nowhere', v: 1 }])).toContain('names the parent "nowhere"');
    expect(treemap([...tree, { n: 'a', p: '', v: 1 }])).toContain('appears twice');
    expect(treemap([{ n: 'a', p: 'b', v: 1 }, { n: 'b', p: 'a', v: 1 }])).toContain('cycle');
    const sankey = (data: unknown[], extra = {}) => issue({ type: 'chart', kind: 'sankey', x: 'from', targetKey: 'to', series: [{ key: 'v' }], data, ...extra });
    expect(sankey([...flows, { from: 'C', to: 'A', v: 1 }])).toContain('cycle');
    expect(sankey([{ from: 'A', to: 'A', v: 1 }])).toContain('itself');
    expect(sankey([{ from: 'A', to: 'B', v: 0 }])).toContain('positive');
    expect(issue({ type: 'chart', kind: 'sankey', x: 'from', series: [{ key: 'v' }], data: flows })).toContain('needs targetKey');
  });
});

const event = (extra: Record<string, unknown>) => ({ time: '2026-12-10T08:00:00Z', label: 'E', ...extra });

describe('timeline time scale', () => {

  it('accepts bars, milestones and lanes', () => {
    expect(issue({ type: 'timeline', scale: 'time', events: [event({ end: '2026-12-10T09:00:00Z', lane: 'CI' }), event({ start: '2026-12-10', lane: 'QA' }), event({})] })).toBeNull();
    // Free-text times stay fine on the list scale.
    expect(issue({ type: 'timeline', events: [{ time: 'J-3', label: 'x', end: 'demain' }] })).toBeNull();
  });

  it('requires ISO starts and ends in order on the time scale', () => {
    expect(issue({ type: 'timeline', scale: 'time', events: [{ time: 'J-3', label: 'x' }] })).toBe('On the time scale each event needs an ISO start (got "J-3").');
    expect(issue({ type: 'timeline', scale: 'time', events: [event({ end: 'demain' })] })).toContain('end must be an ISO date-time');
    expect(issue({ type: 'timeline', scale: 'time', events: [event({ end: '2026-12-09T08:00:00Z' })] })).toContain('is before start');
    expect(issue({ type: 'timeline', scale: 'time', events: [event({ start: '2026-13-45' })] })).toContain('ISO start');
  });

  it('caps the lanes at 12', () => {
    const events = Array.from({ length: 13 }, (_, i) => event({ lane: `l${i}` }));
    expect(issue({ type: 'timeline', events })).toBe('At most 12 lanes (got 13).');
  });

  it('reads ISO dates and refuses free text', () => {
    expect(isoTime('2026-12-10')).toBe(Date.parse('2026-12-10'));
    expect(isoTime('2026-12-10T08:00:00.5+01:00')).not.toBeNull();
    expect(isoTime('J-3')).toBeNull();
    expect(isoTime('2026-02-30T99:99')).toBeNull();
  });
});

describe('prompt', () => {
  const fields = [
    { id: 'pick', kind: 'choice', label: 'Choix', options: ['a', 'b'], required: true },
    { id: 'many', kind: 'choice', label: 'Plusieurs', options: ['x', 'y', 'z'], multiple: true },
    { id: 'ok', kind: 'checkbox', label: 'Accord' },
    { id: 'n', kind: 'number', label: 'Nombre', min: 1, max: 5 },
    { id: 't', kind: 'text', label: 'Texte', min: 2, max: 10 },
  ];
  const prompt = (extra: Record<string, unknown> = {}) => ({ type: 'prompt', question: 'Q ?', fields, ...extra });

  it('accepts every field kind, open or answered', () => {
    expect(issue(prompt({ submitLabel: 'Valider' }))).toBeNull();
    expect(issue(prompt({ state: 'answered', answer: { values: { pick: 'a', many: ['x', 'z'], ok: true, n: 3, t: 'salut' }, at: '2026-12-10T08:00:00Z' } }))).toBeNull();
    // "answered" without values would pass for the user having sent an empty form.
    expect(issue(prompt({ state: 'answered' }))).toMatch(/must carry the answer/);
  });

  it.each([
    [{ fields: [] }, 'too_small'],
    [{ fields: [{ id: 'c', kind: 'choice', label: 'C' }] }, 'needs options'],
    [{ fields: [{ id: 'c', kind: 'text', label: 'C', options: ['a', 'b'] }] }, 'options only apply'],
    [{ fields: [{ id: 'c', kind: 'text', label: 'C', multiple: true }] }, 'multiple only applies'],
    [{ fields: [{ id: 'c', kind: 'checkbox', label: 'C', min: 1 }] }, 'min and max only apply'],
    [{ fields: [{ id: 'c', kind: 'number', label: 'C', min: 5, max: 1 }] }, 'is below min'],
    [{ fields: [{ id: 'c', kind: 'choice', label: 'C', options: ['a', 'a'] }] }, 'Duplicate options: a'],
    [{ fields: [fields[2], fields[2]] }, 'Duplicate field ids: ok'],
    [{ answer: { values: {}, at: 'x' } }, 'must have state "answered"'],
    [{ state: 'answered', answer: { values: { pick: 'c' }, at: 'x' } }, '"c" is not an option'],
  ])('rejects %j', (extra, message) => {
    const result = CardInput.safeParse(card(prompt(extra)));
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.message + i.code).join(' ')).toContain(message);
  });

  it('checks answer values against the fields', () => {
    const f = fields as Parameters<typeof checkPromptAnswer>[0];
    expect(checkPromptAnswer(f, { pick: 'a' })).toEqual([]);
    expect(checkPromptAnswer(f, {})).toEqual(['"Choix" is required.']);
    expect(checkPromptAnswer(f, { pick: 'a', other: 1 })).toEqual(['Unknown field "other".']);
    expect(checkPromptAnswer(f, { pick: ['a'] })).toEqual(['"Choix" takes a single option.']);
    expect(checkPromptAnswer(f, { pick: 'a', many: ['x', 'w'] })).toEqual(['"w" is not an option of "Plusieurs" (options: x, y, z).']);
    expect(checkPromptAnswer(f, { pick: 'a', ok: 'yes' })).toEqual(['"Accord" takes true or false.']);
    expect(checkPromptAnswer(f, { pick: 'a', n: 9 })).toEqual(['"Nombre" must be between 1 and 5 (got 9).']);
    expect(checkPromptAnswer(f, { pick: 'a', n: 'trois' })).toEqual(['"Nombre" takes a number.']);
    expect(checkPromptAnswer(f, { pick: 'a', t: 'x' })).toEqual(['"Texte" must be 2 to 10 characters long (got 1).']);
    expect(checkPromptAnswer(f, { pick: 'a', t: 3 })).toEqual(['"Texte" takes text.']);
    expect(checkPromptAnswer([{ id: 'yes', kind: 'checkbox', label: 'Oui', required: true }], { yes: false })).toEqual(['"Oui" is required.']);
    expect(checkPromptAnswer([{ id: 'm', kind: 'choice', label: 'M', options: ['a', 'b'], multiple: true, required: true }], { m: [] })).toEqual(['"M" is required.']);
    expect(checkPromptAnswer([{ id: 'n', kind: 'number', label: 'N', max: 3 }], { n: 4 })).toEqual(['"N" must be between -∞ and 3 (got 4).']);
  });
});

describe('quiz', () => {
  it('accepts open and multiple-choice questions', () => {
    expect(issue({ type: 'quiz', reveal: 'one-by-one', questions: [{ id: 'q1', prompt: '$1+1$', choices: ['1', '2'], answer: '2', explanation: 'car' }, { id: 'q2', prompt: 'Pourquoi ?', answer: 'Parce que.' }] })).toBeNull();
  });

  it('rejects an answer outside the choices, duplicate ids, no questions or too many', () => {
    expect(issue({ type: 'quiz', questions: [{ id: 'q1', prompt: 'p', choices: ['a', 'b'], answer: 'c' }] })).toBe('The answer "c" is not one of the choices of "q1".');
    expect(issue({ type: 'quiz', questions: [{ id: 'q', prompt: 'p', answer: 'a' }, { id: 'q', prompt: 'p', answer: 'a' }] })).toBe('Duplicate question ids: q.');
    expect(issue({ type: 'quiz', questions: [] })).not.toBeNull();
    expect(issue({ type: 'quiz', questions: Array.from({ length: 51 }, (_, i) => ({ id: `q${i}`, prompt: 'p', answer: 'a' })) })).not.toBeNull();
    expect(issue({ type: 'quiz', reveal: 'random', questions: [{ id: 'q', prompt: 'p', answer: 'a' }] })).not.toBeNull();
  });
});

describe('tree', () => {
  it('accepts a forest with links and statuses', () => {
    expect(issue({ type: 'tree', nodes: [{ id: 'a', label: 'A', status: 'ok', isOpen: true }, { id: 'b', parent: 'a', label: 'B', href: 'card:x', meta: '3' }, { id: 'c', label: 'C' }] })).toBeNull();
  });

  it('names an unknown parent, duplicates and cycles', () => {
    expect(issue({ type: 'tree', nodes: [{ id: 'a', parent: 'z', label: 'A' }] })).toBe('Unknown parent "z" for node "a".');
    expect(issue({ type: 'tree', nodes: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] })).toBe('Duplicate node ids: a.');
    expect(issue({ type: 'tree', nodes: [{ id: 'a', parent: 'b', label: 'A' }, { id: 'b', parent: 'a', label: 'B' }] })).toBe('Cycle in the tree: a → b → a.');
    expect(issue({ type: 'tree', nodes: [{ id: 'a', parent: 'a', label: 'A' }] })).toBe('Cycle in the tree: a → a.');
    // A node hanging below a cycle is not itself reported.
    expect(issue({ type: 'tree', nodes: [{ id: 'a', parent: 'b', label: 'A' }, { id: 'b', parent: 'a', label: 'B' }, { id: 'c', parent: 'a', label: 'C' }] })).toBe('Cycle in the tree: a → b → a.');
  });

  it('caps the node count', () => {
    expect(issue({ type: 'tree', nodes: Array.from({ length: 1001 }, (_, i) => ({ id: `n${i}`, label: 'n' })) })).not.toBeNull();
  });
});

describe('figure maps', () => {
  it('accepts a map framed by its region or by bounds, with regions', () => {
    expect(issue({ type: 'figure', view: { geo: { projection: 'mercator', region: 'europe' } }, shapes: [{ kind: 'region', iso: 'FRA', color: 'ok', label: 'FR' }, { kind: 'point', x: 2.35, y: 48.86 }] })).toBeNull();
    expect(issue({ type: 'figure', view: { xMin: -10, xMax: 30, yMin: 35, yMax: 60, geo: { projection: 'equirect' } }, shapes: [{ kind: 'region', iso: 'DEU', color: 3 }] })).toBeNull();
    expect(figureBounds({ geo: {} })).toEqual({ xMin: -180, xMax: 180, yMin: -58, yMax: 84 });
    expect(figureBounds({ geo: { region: 'europe' } }).xMin).toBe(-25);
  });

  it('rejects regions without a map, bad codes, partial bounds and frames off the globe', () => {
    const view = { xMin: 0, xMax: 10, yMin: 0, yMax: 5 };
    expect(issue({ type: 'figure', view, shapes: [{ kind: 'region', iso: 'FRA', color: 1 }] })).toContain('set view.geo first');
    expect(issue({ type: 'figure', view: { geo: { projection: 'equirect' } }, shapes: [{ kind: 'region', iso: 'fr', color: 1 }] })).toContain('alpha-3');
    expect(issue({ type: 'figure', view: { geo: { projection: 'equirect' } }, shapes: [{ kind: 'region', iso: 'FRA' }] })).not.toBeNull();
    expect(issue({ type: 'figure', view: { xMin: 0, geo: { projection: 'equirect' } }, shapes: [] })).toContain('all four bounds');
    expect(issue({ type: 'figure', view: { xMin: 0, xMax: 1 }, shapes: [] })).toBe('view needs xMin, xMax, yMin and yMax (missing: yMin, yMax).');
    expect(issue({ type: 'figure', view: { xMin: -200, xMax: 0, yMin: 0, yMax: 10, geo: { projection: 'equirect' } }, shapes: [] })).toContain('-180..180');
    expect(issue({ type: 'figure', view: { xMin: 0, xMax: 10, yMin: 0, yMax: 89, geo: { projection: 'mercator' } }, shapes: [] })).toContain('-85..85');
    expect(issue({ type: 'figure', view: { geo: { projection: 'robinson' } }, shapes: [] })).not.toBeNull();
  });
});
