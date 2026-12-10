import { describe, expect, it, vi } from 'vitest';
import { exportCss, tokenRules } from './export-css';
import { boardMain, cardHtml, toHtml } from './export-html';
import { Board, type BoardT, type CardT } from './schema';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const AT = '2026-12-10T11:00:00Z';

function card(id: string, content: unknown, extra: Record<string, unknown> = {}): CardT {
  return { id, title: 'Carte ' + id, updatedAt: AT, content, ...extra } as CardT;
}

function board(cards: CardT[], extra: Partial<BoardT> = {}): BoardT {
  return Board.parse({ id: 'demo', title: 'Démo <b>', columns: 12, sections: [{ id: 's1', title: 'Section 1', description: 'desc' }], cards, createdAt: AT, updatedAt: AT, version: 7, ...extra });
}

describe('toHtml', () => {
  it('is one self-contained page: inlined styles, no script, a CSP that forbids loading anything', () => {
    const html = toHtml(board([card('k', { type: 'kpi', value: 42 })]), { css: '.x{color:red}</style><b>', now: NOW });
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toContain('</style><b>');
    expect(html).toContain('default-src &#39;none&#39;');
    expect(html).toContain('.x{color:red}');
    expect(html).not.toMatch(/<link|src="http/);
    expect(html).toContain('Démo &lt;b&gt;');
    expect(html).toContain('version 7');
    expect(html).toContain('data-astryx-theme="neutral"');
  });

  it('adds only a nonce script in mirror mode', () => {
    const html = toHtml(board([]), { css: '', now: NOW, live: { nonce: 'abc', events: '/b/demo/events</script>' } });
    expect(html).toContain('<script nonce="abc">');
    expect(html).toContain('script-src &#39;nonce-abc&#39;');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).toContain('Miroir en lecture seule');
  });

  it('groups cards by section, loose cards first, and keeps a chosen card only', () => {
    const b = board([card('a', { type: 'markdown', markdown: 'A' }, { section: 's1' }), card('b', { type: 'markdown', markdown: 'B' })]);
    const main = boardMain(b, { now: NOW });
    expect(main.indexOf('card-b')).toBeLessThan(main.indexOf('Section 1'));
    expect(main.indexOf('Section 1')).toBeLessThan(main.indexOf('card-a'));
    expect(boardMain(b, { now: NOW, cards: ['a'] })).not.toContain('card-b');
    expect(boardMain(board([]), { now: NOW })).toContain('Aucune carte.');
    expect(boardMain(b, { now: NOW, url: 'http://127.0.0.1:3333/b/demo' })).toContain('href="http://127.0.0.1:3333/b/demo"');
  });

  it('marks stale cards and shows owner, source and tone', () => {
    const html = boardMain(board([card('s', { type: 'kpi', value: '1' }, { staleAfter: 60, owner: 'agent-1', source: 'cmd', tone: 'error' })]), { now: NOW });
    expect(html).toContain('data-stale="1"');
    expect(html).toContain('Périmée');
    expect(html).toContain('Responsable : agent-1');
    expect(html).toContain('Source : cmd');
    expect(html).toContain('data-tone="error"');
  });
});

describe('cardHtml', () => {
  const cases: [string, unknown, RegExp[]][] = [
    ['kpi', { type: 'kpi', value: 1234.5, unit: 'ms', caption: 'cap', delta: { value: '+4%', direction: 'down' }, status: 'warning', sparkline: [1, 3, 2] }, [/1\s234,5/, /data-sentiment="negative"/, /<svg class="sparkline"/, /Attention/]],
    ['plain kpi', { type: 'kpi', value: 'n/a', delta: { value: '0', direction: 'flat' } }, [/data-sentiment="neutral"/]],
    ['markdown', { type: 'markdown', markdown: '# Titre\n\nUn **gras** et \x60code\x60 [lien](https://x.test) [js](javascript:alert(1))\nsuite\n\n- a\n- b\n\n1. un\n\n> cité\n\n\x60\x60\x60\n<b>x</b>\n\x60\x60\x60\n\n$$\nx^2\n$$\n\n$$y$$\n\nen ligne $a+b$ _it_ *it2*' }, [/<h4>Titre<\/h4>/, /<strong>gras<\/strong>/, /<code>code<\/code>/, /href="https:\/\/x.test"/, /<br>suite/, /<ul><li>a<\/li><li>b<\/li><\/ul>/, /<ol><li>un<\/li><\/ol>/, /<blockquote>/, /&lt;b&gt;x&lt;\/b&gt;/, /<math/, /<em>it<\/em>/, /<em>it2<\/em>/]],
    ['math', { type: 'math', latex: '\\frac{a}{b}', caption: 'c' }, [/<math/, /display="block"/]],
    ['code', { type: 'code', code: '+a\n-b\n@@ h\nc', diff: true, filename: 'f.ts', lineNumbers: true, highlightLines: [4] }, [/data-diff="add"/, /data-diff="del"/, /data-diff="hunk"/, /data-mark="1"/, /class="ln"/, /f\.ts/]],
    ['alert', { type: 'alert', status: 'error', message: 'Boum', description: 'détail' }, [/data-status="error"/, /Boum/]],
    ['table', { type: 'table', columns: [{ key: 'a', header: 'A', align: 'end', format: 'percent' }, { key: 'b', header: 'B', format: 'status' }, { key: 'c', header: 'C', format: 'date' }, { key: 'd', header: 'D', format: 'number' }], rows: [{ a: 0.5, b: 'ok', c: '2026-01-02', d: 3 }, { a: null }] }, [/50\s?%/, /data-align="end"/, /OK/]],
    ['empty table', { type: 'table', columns: [{ key: 'a', header: 'A' }], rows: [] }, [/Aucune ligne/]],
    ['metadata', { type: 'metadata', items: [{ label: 'K', value: 'V' }] }, [/<dt>K<\/dt><dd>V<\/dd>/]],
    ['status', { type: 'status', items: [{ label: 'db', status: 'error', detail: 'down', updatedAt: AT }] }, [/data-status="error"/, /down/]],
    ['list', { type: 'list', ordered: true, items: [{ label: 'x', href: 'https://e.test', meta: 'm', description: 'd', status: 'ok' }, { label: 'y', href: 'card:k' }] }, [/<ol class="rows">/, /href="https:\/\/e.test"/]],
    ['progress', { type: 'progress', items: [{ label: 'p', value: 30, max: 60 }, { label: 'q', value: 5, valueLabel: '5 / 10' }] }, [/<meter min="0" max="60" value="30">/, /50 %/, /5 \/ 10/]],
    ['gauge', { type: 'gauge', items: [{ label: 'cpu', value: 90, unit: '%', caption: 'c', thresholds: [{ at: 50, status: 'warning' }, { at: 80, status: 'error' }] }, { label: 'z', value: 0 }] }, [/<svg class="gauge"/, /color-text-error/]],
    ['timeline', { type: 'timeline', events: [{ time: 'J-3', label: 'L', lane: 'ops', description: 'd', status: 'ok' }, { time: AT, label: 'M', end: '2026-12-11T00:00:00Z' }] }, [/J-3/, /\[ops\]/, /→/]],
    ['log', { type: 'log', lines: [{ text: 'bad <x>', level: 'error', time: AT }, { text: 'ok' }] }, [/data-level="error"/, /bad &lt;x&gt;/]],
    ['kanban', { type: 'kanban', columns: [{ id: 'todo', label: 'À faire', status: 'info' }, { id: 'done', label: 'Fait' }], items: [{ label: 'i', column: 'todo', meta: 'm', description: 'd', href: 'https://k.test' }] }, [/À faire <small>\(1\)<\/small>/, /Fait <small>\(0\)<\/small>/]],
    ['prompt', { type: 'prompt', question: 'Q ?', fields: [{ id: 'c', kind: 'choice', label: 'Choix', options: ['a', 'b'] }, { id: 'n', kind: 'checkbox', label: 'Ok' }, { id: 'm', kind: 'choice', label: 'Multi', options: ['x', 'y'], multiple: true }, { id: 'z', kind: 'text', label: 'Z' }], state: 'answered', answer: { values: { c: 'a', n: true, m: ['x', 'y'] }, at: AT } }, [/<strong>a<\/strong>/, /<strong>Oui<\/strong>/, /x, y/, /Répondu le/, /—/]],
    ['open prompt', { type: 'prompt', question: 'Q', fields: [{ id: 't', kind: 'text', label: 'T' }] }, [/En attente de réponse/]],
    ['quiz', { type: 'quiz', questions: [{ id: 'q1', prompt: '1+1 ?', choices: ['1', '2'], answer: '2', explanation: 'facile' }, { id: 'q2', prompt: 'x', answer: 'y' }] }, [/<details><summary>Réponse<\/summary>/, /facile/]],
    ['tree', { type: 'tree', nodes: [{ id: 'r', label: 'root', isOpen: true, status: 'error' }, { id: 'c', parent: 'r', label: 'child', meta: 'm', href: 'https://t.test' }] }, [/<details open><summary>/, /child/]],
  ];
  it.each(cases)('renders %s', (_name, content, patterns) => {
    const html = cardHtml(card('x', content));
    for (const p of patterns) expect(html).toMatch(p);
    expect(html).not.toMatch(/href="javascript:/);
  });

  it('draws line, area, bar (grouped and stacked) and pie charts as SVG with annotations', () => {
    const data = [{ d: 'a', v: 1, w: 2 }, { d: 'b', v: -3, w: null }, { d: 'c', v: 5, w: 1 }];
    const annotations = [
      { kind: 'line', axis: 'y', value: 4, label: 'seuil', status: 'error' },
      { kind: 'line', axis: 'x', value: 'b', label: 'evt' },
      { kind: 'band', from: 'a', to: 'b', status: 'warning' },
      { kind: 'band', axis: 'y', from: 0, to: 2 },
    ];
    for (const kind of ['line', 'area', 'bar']) {
      for (const stacked of [false, true]) {
        const html = cardHtml(card('c', { type: 'chart', kind, x: 'd', stacked, unit: 'ms', series: [{ key: 'v' }, { key: 'w', label: 'W' }, { key: 'v', hidden: true }], data, annotations }));
        expect(html).toContain('<svg class="chart"');
        expect(html).toContain('seuil');
        expect(html).toContain('Données (3)');
      }
    }
    const pie = cardHtml(card('p', { type: 'chart', kind: 'pie', x: 'd', series: [{ key: 'v' }], data: [{ d: 'a', v: 1 }, { d: 'b', v: 3 }] }));
    expect(pie).toContain('<svg class="chart pie"');
    expect(pie).toContain('75 %');
    const whole = cardHtml(card('p', { type: 'chart', kind: 'pie', x: 'd', series: [{ key: 'v' }], data: [{ d: 'a', v: 1 }] }));
    expect(whole).toContain('<circle');
    const flat = cardHtml(card('f', { type: 'chart', kind: 'line', x: 'd', series: [{ key: 'v' }], data: [{ d: 'a', v: 2 }], yDomain: [0, 10] }));
    expect(flat).toContain('<polyline');
    const same = cardHtml(card('g', { type: 'chart', kind: 'line', x: 'd', series: [{ key: 'v' }], data: [{ d: 'a', v: 2 }, { d: 'b', v: 2 }] }));
    expect(same).toContain('<polyline');
    expect(cardHtml(card('e', { type: 'chart', kind: 'line', x: 'd', series: [{ key: 'v' }], data: [] }))).toContain('Données (0)');
    const composed = cardHtml(card('m', { type: 'chart', kind: 'composed', x: 'd', stacked: true, series: [{ key: 'v', type: 'bar' }, { key: 'w', type: 'area' }, { key: 'u' }], data: [{ d: 'a', v: 1, w: 2, u: 3 }, { d: 'b', v: 2, w: 1, u: 4 }] }));
    expect(composed).toContain('<rect');
    expect(composed).toContain('<polygon');
    expect(composed).toContain('<polyline');
    // Kinds with no static drawing show their data, with the flow target column, open.
    const flows = cardHtml(card('s', { type: 'chart', kind: 'sankey', x: 'from', targetKey: 'to', series: [{ key: 'v', label: 'Montant' }], data: [{ from: 'A', to: 'B', v: 1200 }] }));
    expect(flows).not.toContain('<svg');
    expect(flows).toContain('<details open>');
    expect(flows).toMatch(/to<\/th>.*Montant/s);
  });

  it('draws figures and maps as SVG', () => {
    const shapes = [
      { kind: 'point', x: 1, y: 1, label: 'P' },
      { kind: 'segment', from: [0, 0], to: [1, 1], dashed: true, label: 'S' },
      { kind: 'vector', from: [0, 0], to: [1, 0], color: 2 },
      { kind: 'line', through: [[0, 0], [1, 2]] },
      { kind: 'line', through: [[1, 0], [1, 2]], dashed: true },
      { kind: 'circle', center: [0, 0], r: 1, fill: true, color: 'ok' },
      { kind: 'polygon', points: [[0, 0], [1, 0], [0, 1]], fill: true },
      { kind: 'polyline', points: [[0, 0], [1, 1]] },
      { kind: 'text', x: 0, y: 0, text: 'T<' },
      { kind: 'text', x: 1, y: 0, text: 'U', color: 1 },
    ];
    const html = cardHtml(card('fig', { type: 'figure', view: { xMin: -2, xMax: 2, yMin: -2, yMax: 2, grid: true, axes: true, equalAspect: true }, shapes, description: 'desc' }));
    expect(html).toContain('<svg class="figure"');
    expect(html).toContain('marker-end="url(#arrow-fig)"');
    expect(html).toContain('T&lt;');
    expect(html).toContain('<figcaption');
    const map = cardHtml(card('map', { type: 'figure', view: { geo: { projection: 'mercator', region: 'europe' } }, shapes: [{ kind: 'region', iso: 'FRA', color: 'error', label: 'ici' }, { kind: 'point', x: 2.35, y: 48.85 }] }));
    expect(map).toContain('France : ici');
  });
});

describe('exportCss', () => {
  it('keeps only the token rules of astryx.css', () => {
    expect(tokenRules(':root, .a{--x:1}\n.b{color:red}\n  :root, .c{--y:2;}')).toBe('@layer astryx-base {\n:root, .a{--x:1}\n  :root, .c{--y:2;}\n}');
  });

  it('reads the reset, tokens and theme from node_modules, and survives missing files', () => {
    const css = exportCss();
    expect(css).toContain('--spacing-4');
    expect(css).toContain('data-astryx-theme="neutral"');
    expect(exportCss()).toBe(css);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(exportCss('/nowhere')).toContain('@layer reset');
  });
});
