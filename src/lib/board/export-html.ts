import { isStale } from '@/components/board/filter';
import { formatDuration, formatNumber, formatPercent, SERIES_COLORS, STATUS_COLOR, STATUS_LABEL, TONE_LABEL } from '@/components/board/status';
import { chartColumns } from './chart-shapes';
import { selectCards } from './export';
import { chartSvg, figureSvg, gaugeSvg, sparklineSvg } from './export-svg';
import { esc, inline, link, markdown, math } from './html-text';
import type { BoardT, CardT, StatusT } from './schema';

/**
 * The board as one self-contained HTML page: the Astryx theme inlined, cards rendered on the
 * server, no script and nothing fetched. It is a snapshot ("frozen" view): no live updates,
 * timers, tabs or toggles; grouped cards are shown one after the other and quiz answers sit in
 * <details>. The LAN mirror reuses the same markup with a small script that reloads it on change.
 */

export interface HtmlOptions {
  /** Stylesheet inlined in the page (the Astryx reset, tokens and theme; see export-css.ts). */
  css: string;
  /** Snapshot time, for staleness and the "Instantané du" line; default now. */
  now?: number;
  /** Only these cards, in board order. */
  cards?: string[];
  /** Address of the live board, shown in the header. */
  url?: string;
  /**
   * Mirror mode: a script (allowed by this nonce) listens to the events URL and swaps the page
   * content when the board changes. Without it the page has no script at all.
   */
  live?: { nonce: string; events: string };
}

type Content<T extends CardT['content']['type']> = Extract<CardT['content'], { type: T }>;

const DATE = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
const SHORT = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

/** A date-time as French text; free text ("J-3") stays as it is. */
function when(value: string | undefined): string {
  if (!value) return '';
  const t = Date.parse(value);
  return Number.isNaN(t) || !/^\d{4}-\d{2}-\d{2}/.test(value) ? value : SHORT.format(t);
}

const dot = (status: StatusT | undefined) => (status ? '<span class="dot" data-status="' + status + '" title="' + STATUS_LABEL[status] + '"></span>' : '');
const statusWord = (status: StatusT | undefined) => (status ? '<span class="status">' + dot(status) + esc(STATUS_LABEL[status!]) + '</span>' : '');

/** Same rule as the live gauge: the status of the last threshold at or below the value. */
function gaugeStatus(item: Content<'gauge'>['items'][number]): StatusT | undefined {
  let status: StatusT | undefined;
  for (const t of item.thresholds ?? []) if (item.value >= t.at) status = t.status;
  return status;
}

function formatCell(value: unknown, format: string | undefined): string {
  if (value === null || value === undefined) return '';
  if (format === 'percent' && typeof value === 'number') return esc(formatPercent(value));
  if (format === 'number' && typeof value === 'number') return esc(formatNumber(value));
  if (format === 'date' && typeof value === 'string') return esc(when(value));
  if (format === 'status' && typeof value === 'string' && value in STATUS_LABEL) return statusWord(value as StatusT);
  return esc(value);
}

function dataTable(headers: string[], rows: string[][], align?: (string | undefined)[]): string {
  const attr = (i: number) => (align?.[i] ? ' data-align="' + esc(align[i]) + '"' : '');
  const th = headers.map((h, i) => '<th' + attr(i) + '>' + esc(h) + '</th>').join('');
  const body = rows.map((r) => '<tr>' + r.map((c, i) => '<td' + attr(i) + '>' + c + '</td>').join('') + '</tr>').join('');
  return '<table><thead><tr>' + th + '</tr></thead><tbody>' + body + '</tbody></table>';
}

function kpi(c: Content<'kpi'>): string {
  const sentiment = c.delta ? (c.delta.sentiment ?? (c.delta.direction === 'up' ? 'positive' : c.delta.direction === 'down' ? 'negative' : 'neutral')) : '';
  const color = c.status ? STATUS_COLOR[c.status] : SERIES_COLORS[0]!;
  return (
    '<p class="kpi"><strong>' + esc(typeof c.value === 'number' ? formatNumber(c.value) : c.value) + '</strong>' + (c.unit ? ' <small>' + esc(c.unit) + '</small>' : '') +
    (c.delta ? ' <span class="delta" data-sentiment="' + sentiment + '">' + esc(c.delta.value) + '</span>' : '') + (c.status ? ' ' + statusWord(c.status) : '') + '</p>' +
    (c.sparkline?.length ? sparklineSvg(c.sparkline, color) : '') + (c.caption ? '<p class="muted">' + esc(c.caption) + '</p>' : '')
  );
}

function code(c: Content<'code'>): string {
  const start = c.startLine ?? 1;
  const marked = new Set(c.highlightLines ?? []);
  const lines = c.code.replace(/\r\n?/g, '\n').split('\n').map((l, i) => {
    const n = start + i;
    const kind = c.diff ? (l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : '') : '';
    return '<span class="line"' + (kind ? ' data-diff="' + kind + '"' : '') + (marked.has(n) ? ' data-mark="1"' : '') + '>' + (c.lineNumbers ? '<span class="ln">' + n + '</span>' : '') + esc(l) + '</span>';
  });
  return (c.filename ? '<p class="muted"><code>' + esc(c.filename) + '</code></p>' : '') + '<pre class="code"><code>' + lines.join('') + '</code></pre>';
}

/** Nested lists; a node with children is a <details>, open when the card says so. */
function tree(c: Content<'tree'>): string {
  const ids = new Set(c.nodes.map((n) => n.id));
  const children = new Map<string | undefined, Content<'tree'>['nodes']>();
  for (const node of c.nodes) {
    const parent = node.parent && ids.has(node.parent) ? node.parent : undefined;
    children.set(parent, [...(children.get(parent) ?? []), node]);
  }
  const walk = (parent: string | undefined): string => {
    const items = children.get(parent) ?? [];
    if (!items.length) return '';
    return (
      '<ul class="tree">' +
      items
        .map((node) => {
          const head = dot(node.status) + link(node.label, node.href) + (node.meta ? ' <small>' + esc(node.meta) + '</small>' : '');
          const sub = walk(node.id);
          return '<li>' + (sub ? '<details' + (node.isOpen ? ' open' : '') + '><summary>' + head + '</summary>' + sub + '</details>' : head) + '</li>';
        })
        .join('') +
      '</ul>'
    );
  };
  return walk(undefined);
}

const shown = (v: unknown) => (v === undefined ? '—' : Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Oui' : 'Non') : String(v));

function prompt(c: Content<'prompt'>): string {
  const fields = c.fields.map((f) => '<li>' + esc(f.label) + (f.options ? ' <small>(' + esc(f.options.join(' / ')) + ')</small>' : '') + (c.answer ? ' : <strong>' + esc(shown(c.answer.values[f.id])) + '</strong>' : '') + '</li>').join('');
  return markdown(c.question) + '<ul>' + fields + '</ul>' + (c.answer ? '<p class="muted">Répondu le ' + esc(when(c.answer.at)) + '</p>' : '<p class="muted">En attente de réponse.</p>');
}

function quiz(c: Content<'quiz'>): string {
  const item = (q: Content<'quiz'>['questions'][number]) =>
    '<li>' + markdown(q.prompt) + (q.choices?.length ? '<ul>' + q.choices.map((ch) => '<li>' + inline(ch) + '</li>').join('') + '</ul>' : '') +
    '<details><summary>Réponse</summary><p><strong>' + inline(q.answer) + '</strong></p>' + (q.explanation ? markdown(q.explanation) : '') + '</details></li>';
  return '<ol class="quiz">' + c.questions.map(item).join('') + '</ol>';
}

const value = (v: unknown) => esc(typeof v === 'number' ? formatNumber(v) : (v ?? ''));
const small = (text: string | undefined) => (text ? ' <small>' + esc(text) + '</small>' : '');
const desc = (text: string | undefined) => (text ? '<br>' + inline(text) : '');

/** The body of one card, by content type. */
export function cardHtml(card: CardT): string {
  const c = card.content;
  switch (c.type) {
    case 'kpi':
      return kpi(c);
    case 'markdown':
      return '<section class="prose">' + markdown(c.markdown) + '</section>';
    case 'math':
      return '<p class="math">' + math(c.latex, true) + '</p>' + (c.caption ? '<p class="muted">' + esc(c.caption) + '</p>' : '');
    case 'code':
      return code(c);
    case 'alert':
      return '<aside class="alert" data-status="' + c.status + '"><p><strong>' + esc(c.message) + '</strong></p>' + (c.description ? markdown(c.description) : '') + '</aside>';
    case 'table':
      return c.rows.length
        ? dataTable(
            c.columns.map((col) => col.header),
            c.rows.map((row) => c.columns.map((col) => formatCell(row[col.key], col.format))),
            c.columns.map((col) => col.align),
          )
        : '<p class="muted">Aucune ligne.</p>';
    case 'chart': {
      const columns = chartColumns(c);
      const rows = c.data.map((row) => columns.map((col, i) => (i === 0 ? esc(row[col.key] ?? '') : value(row[col.key]))));
      // Kinds with no static drawing (scatter, radar, hierarchies, flows) show their data at once.
      const svg = chartSvg(c, card.title);
      return (svg ? '<figure>' + svg + '</figure><details>' : '<details open>') + '<summary>Données (' + c.data.length + ')</summary>' + dataTable(columns.map((col) => col.label), rows) + '</details>';
    }
    case 'metadata':
      return '<dl class="meta">' + c.items.map((i) => '<dt>' + esc(i.label) + '</dt><dd>' + esc(i.value) + '</dd>').join('') + '</dl>';
    case 'status':
      return '<ul class="rows">' + c.items.map((i) => '<li>' + dot(i.status) + '<strong>' + esc(i.label) + '</strong> ' + esc(STATUS_LABEL[i.status]) + (i.detail ? ' — ' + esc(i.detail) : '') + small(i.updatedAt && when(i.updatedAt)) + '</li>').join('') + '</ul>';
    case 'list': {
      const tag = c.ordered ? 'ol' : 'ul';
      return '<' + tag + ' class="rows">' + c.items.map((i) => '<li>' + dot(i.status) + '<strong>' + link(i.label, i.href) + '</strong>' + small(i.meta) + desc(i.description) + '</li>').join('') + '</' + tag + '>';
    }
    case 'progress':
      return (
        '<ul class="rows">' +
        c.items
          .map((i) => {
            const max = i.max ?? 100;
            const label = i.valueLabel ?? Math.round((i.value / max) * 100) + ' %';
            return '<li><strong>' + esc(i.label) + '</strong> ' + esc(label) + ' ' + dot(i.status) + '<meter min="0" max="' + max + '" value="' + i.value + '">' + esc(label) + '</meter></li>';
          })
          .join('') +
        '</ul>'
      );
    case 'gauge':
      return (
        '<ul class="gauges">' +
        c.items
          .map((i) => {
            const status = gaugeStatus(i);
            const color = status ? STATUS_COLOR[status] : SERIES_COLORS[0]!;
            return '<li>' + gaugeSvg(i.value, i.min ?? 0, i.max ?? 100, color, i.label) + '<strong>' + esc(formatNumber(i.value)) + (i.unit ? ' ' + esc(i.unit) : '') + '</strong><br>' + esc(i.label) + (i.caption ? '<br><small>' + esc(i.caption) + '</small>' : '') + '</li>';
          })
          .join('') +
        '</ul>'
      );
    case 'timeline':
      // The time scale (bars on an axis) is shown as the same dated list: start, end and lane stay readable.
      return (
        '<ol class="timeline">' +
        c.events.map((e) => '<li>' + dot(e.status) + '<time>' + esc(when(e.start ?? e.time)) + (e.end ? ' → ' + esc(when(e.end)) : '') + '</time> <strong>' + esc(e.label) + '</strong>' + small(e.lane && '[' + e.lane + ']') + desc(e.description) + '</li>').join('') +
        '</ol>'
      );
    case 'log':
      return '<pre class="log">' + c.lines.map((l) => '<span class="line"' + (l.level ? ' data-level="' + l.level + '"' : '') + '>' + esc([l.time && when(l.time), l.level && '[' + l.level + ']', l.text].filter(Boolean).join(' ')) + '</span>').join('') + '</pre>';
    case 'kanban':
      return (
        '<section class="kanban">' +
        c.columns
          .map((col) => {
            const items = c.items.filter((i) => i.column === col.id);
            return '<section><h4>' + dot(col.status) + esc(col.label) + ' <small>(' + items.length + ')</small></h4><ul class="rows">' + items.map((i) => '<li>' + dot(i.status) + link(i.label, i.href) + small(i.meta) + desc(i.description) + '</li>').join('') + '</ul></section>';
          })
          .join('') +
        '</section>'
      );
    case 'figure':
      return '<figure>' + figureSvg(c, card.id, c.description ?? card.title) + (c.description ? '<figcaption class="muted">' + esc(c.description) + '</figcaption>' : '') + '</figure>';
    case 'prompt':
      return prompt(c);
    case 'quiz':
      return quiz(c);
    case 'tree':
      return tree(c);
  }
}

function cardArticle(card: CardT, now: number, columns: number): string {
  const span = Math.min(columns, card.span ?? 4);
  const stale = isStale(card, now);
  const footer = [
    card.source && 'Source : ' + esc(card.source),
    card.owner && 'Responsable : ' + esc(card.owner),
    'Mis à jour ' + esc(when(card.updatedAt)),
    stale && '<strong>Périmée</strong> (plus de ' + esc(formatDuration(card.staleAfter!)) + ')',
  ].filter(Boolean);
  const tone = card.tone && card.tone !== 'neutral' ? '<span class="dot" data-tone="' + card.tone + '" title="' + esc(TONE_LABEL[card.tone]) + '"></span>' : '';
  return (
    '<article class="card" id="card-' + esc(card.id) + '" style="--span: ' + span + '"' + (stale ? ' data-stale="1"' : '') + '>' +
    '<header><h3>' + tone + esc(card.title) + '</h3>' + (card.subtitle ? '<p class="muted">' + esc(card.subtitle) + '</p>' : '') + '</header>' +
    cardHtml(card) +
    '<footer>' + footer.join(' · ') + '</footer></article>'
  );
}

/** The page content (header and cards): also what the mirror swaps in on a change. */
export function boardMain(board: BoardT, opts: Omit<HtmlOptions, 'css'> = {}): string {
  const now = opts.now ?? Date.now();
  const cards = selectCards(board, { cards: opts.cards, now });
  const known = new Set(board.sections.map((s) => s.id));
  const grid = (list: CardT[]) => '<section class="grid" style="--columns: ' + board.columns + '">' + list.map((c) => cardArticle(c, now, board.columns)).join('') + '</section>';
  const parts: string[] = [];
  const loose = cards.filter((c) => c.section === undefined || !known.has(c.section));
  if (loose.length) parts.push(grid(loose));
  for (const section of board.sections) {
    const inSection = cards.filter((c) => c.section === section.id);
    if (!inSection.length) continue;
    parts.push('<section class="board-section" id="section-' + esc(section.id) + '"><h2>' + esc(section.title) + '</h2>' + (section.description ? '<p class="muted">' + esc(section.description) + '</p>' : '') + grid(inSection) + '</section>');
  }
  if (!cards.length) parts.push('<p class="muted">Aucune carte.</p>');
  const stamp = (opts.live ? 'Miroir en lecture seule · état du ' : 'Instantané du ') + esc(DATE.format(now)) + ' · version ' + board.version;
  const url = opts.url && !opts.live ? ' · <a href="' + esc(opts.url) + '">' + esc(opts.url) + '</a>' : '';
  return (
    '<header class="page"><h1>' + esc(board.title) + '</h1>' + (board.subtitle ? '<p class="muted">' + esc(board.subtitle) + '</p>' : '') +
    '<p class="muted" data-stamp="1">' + stamp + url + '</p></header>' + parts.join('')
  );
}

/** Styles of the export markup, on Astryx tokens only, so it follows the theme in light and dark. */
export const EXPORT_CSS = `
body { margin: 0; background: var(--color-background-body); color: var(--color-text-primary); font-family: var(--font-family-body); }
main { max-width: calc(var(--spacing-12) * 32); margin: 0 auto; padding: var(--spacing-6); display: flex; flex-direction: column; gap: var(--spacing-6); }
h1, h2, h4 { margin: 0; }
h3 { margin: 0; font-size: var(--text-heading-5-size); display: flex; align-items: center; gap: var(--spacing-2); }
.page p, .board-section > p { margin: var(--spacing-1) 0 0; }
.board-section { display: flex; flex-direction: column; gap: var(--spacing-3); }
.muted, small, .card > footer, time { color: var(--color-text-secondary); }
.grid { display: grid; grid-template-columns: repeat(var(--columns, 12), minmax(0, 1fr)); gap: var(--spacing-4); }
.card { grid-column: span var(--span, 4); background: var(--color-background-card); border: 1px solid var(--color-border); border-radius: var(--radius-container); padding: var(--spacing-4); display: flex; flex-direction: column; gap: var(--spacing-3); min-width: 0; overflow-wrap: anywhere; break-inside: avoid; }
.card[data-stale] { border-style: dashed; }
.card > header p { margin: 0; }
.card > footer { font-size: var(--text-supporting-size); margin-top: auto; }
.dot { display: inline-block; width: var(--spacing-2); height: var(--spacing-2); border-radius: var(--radius-full); background: var(--color-text-secondary); margin-inline-end: var(--spacing-1-5); flex: none; vertical-align: middle; }
.dot[data-status="ok"], .dot[data-tone="success"] { background: var(--color-text-success); }
.dot[data-status="warning"], .dot[data-tone="warning"] { background: var(--color-text-warning); }
.dot[data-status="error"], .dot[data-tone="error"] { background: var(--color-text-error); }
.dot[data-status="info"], .dot[data-tone="info"] { background: var(--color-text-info); }
.kpi { margin: 0; font-size: var(--text-heading-2-size); }
.kpi small, .kpi .status, .kpi .delta { font-size: var(--text-body-size); }
.delta[data-sentiment="positive"] { color: var(--color-text-success); }
.delta[data-sentiment="negative"] { color: var(--color-text-error); }
.sparkline { width: 100%; height: var(--spacing-8); }
table { border-collapse: collapse; width: 100%; font-size: var(--text-supporting-size); }
th, td { text-align: start; padding: var(--spacing-1) var(--spacing-2); border-bottom: 1px solid var(--color-border); vertical-align: top; }
th[data-align="end"], td[data-align="end"] { text-align: end; }
th[data-align="center"], td[data-align="center"] { text-align: center; }
pre { margin: 0; padding: var(--spacing-3); background: var(--color-background-muted); border-radius: var(--radius-element); overflow: auto; max-height: calc(var(--spacing-12) * 10); }
pre .line { display: block; white-space: pre; min-height: 1lh; }
.ln { display: inline-block; min-width: var(--spacing-8); color: var(--color-text-secondary); user-select: none; }
.line[data-diff="add"] { color: var(--color-text-success); }
.line[data-diff="del"], .line[data-level="error"] { color: var(--color-text-error); }
.line[data-diff="hunk"] { color: var(--color-text-info); }
.line[data-level="warn"] { color: var(--color-text-warning); }
.line[data-mark] { background: var(--color-overlay-hover); }
.alert { border-inline-start: var(--spacing-1) solid var(--color-text-info); padding: var(--spacing-2) var(--spacing-3); background: var(--color-background-muted); border-radius: var(--radius-element); }
.alert[data-status="success"] { border-color: var(--color-text-success); }
.alert[data-status="warning"] { border-color: var(--color-text-warning); }
.alert[data-status="error"] { border-color: var(--color-text-error); }
.alert p { margin: 0; }
.rows { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--spacing-2); }
ol.rows { list-style: decimal inside; }
meter { display: block; width: 100%; }
dl.meta { display: grid; grid-template-columns: max-content 1fr; gap: var(--spacing-1) var(--spacing-3); margin: 0; }
dl.meta dt { color: var(--color-text-secondary); }
dl.meta dd { margin: 0; }
.gauges { display: flex; flex-wrap: wrap; gap: var(--spacing-4); padding: 0; margin: 0; list-style: none; text-align: center; }
.gauges li { flex: 1 1 0; }
.gauge { display: block; width: 100%; max-width: calc(var(--spacing-12) * 4); margin: 0 auto; }
.kanban { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: var(--spacing-3); }
.kanban h4 { margin-bottom: var(--spacing-2); }
.timeline { margin: 0; padding-inline-start: var(--spacing-4); display: flex; flex-direction: column; gap: var(--spacing-2); }
.tree { margin: 0; padding-inline-start: var(--spacing-4); list-style: none; }
.card > .tree { padding: 0; }
figure { margin: 0; }
svg.chart, svg.figure { width: 100%; height: auto; display: block; }
svg.pie { max-width: calc(var(--spacing-12) * 5); margin: 0 auto; }
svg .grid { stroke: var(--color-border); stroke-width: 0.5; }
svg .axis { stroke: var(--color-text-secondary); stroke-width: 1; }
svg text { fill: var(--color-text-secondary); }
svg .border { stroke: var(--color-border); stroke-width: 0.5; }
.legend { display: flex; flex-wrap: wrap; gap: var(--spacing-3); list-style: none; padding: 0; margin: var(--spacing-2) 0 0; font-size: var(--text-supporting-size); }
.legend li { display: flex; align-items: center; }
.swatch { width: var(--spacing-3); height: var(--spacing-3); margin-inline-end: var(--spacing-1); vertical-align: middle; }
.math { overflow-x: auto; margin: 0; }
details summary { cursor: pointer; color: var(--color-text-secondary); }
.prose ul { list-style: disc; padding-inline-start: var(--spacing-5); }
.prose ol { list-style: decimal; padding-inline-start: var(--spacing-5); }
.prose > :first-child { margin-top: 0; }
.prose > :last-child { margin-bottom: 0; }
a { color: var(--color-accent); }
@media (max-width: 48rem) { .card { grid-column: 1 / -1; } .kanban { grid-auto-flow: row; } }
@media print { main { max-width: none; padding: 0; } }
`;

/**
 * The whole document. Its own CSP forbids every script and request (inline styles only), so an
 * exported file opened later, anywhere, can neither run nor load anything, even if board text
 * held markup that got past the escaping. In mirror mode only the nonce-bearing script runs.
 */
export function toHtml(board: BoardT, opts: HtmlOptions): string {
  const base = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";
  const csp = opts.live ? base + "; script-src 'nonce-" + opts.live.nonce + "'; connect-src 'self'" : base;
  const script = opts.live ? '<script nonce="' + esc(opts.live.nonce) + '">' + liveScript(opts.live.events) + '</script>' : '';
  return (
    '<!doctype html>\n<html lang="fr"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="' + esc(csp) + '">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="referrer" content="no-referrer">' +
    '<title>' + esc(board.title) + ' · Board AI</title>' +
    // A stylesheet cannot close its own <style> element: a "</style" inside the theme text would.
    '<style>' + opts.css.replace(/<\/style/gi, '') + '</style><style>' + EXPORT_CSS + '</style></head>' +
    '<body data-astryx-theme="neutral"><main>' + boardMain(board, opts) + '</main>' + script + '</body></html>\n'
  );
}

/**
 * Mirror page script: on each "change" event, fetch the page again and swap <main>, keeping the
 * scroll position. Same origin only (connect-src 'self'); the cookie set at the first visit
 * authenticates both requests.
 */
function liveScript(events: string): string {
  // JSON is a valid JS string literal; "<" is escaped so the text cannot close the <script>.
  const url = JSON.stringify(events).replace(/</g, '\\x3c');
  return (
    '(()=>{const s=new EventSource(' + url + ');let busy=false;' +
    's.addEventListener("change",async()=>{if(busy)return;busy=true;try{const r=await fetch(location.pathname,{credentials:"same-origin",cache:"no-store"});' +
    'if(r.ok){const d=new DOMParser().parseFromString(await r.text(),"text/html");const m=d.querySelector("main");if(m){const y=scrollY;document.querySelector("main").replaceWith(m);scrollTo(0,y);}}}finally{busy=false;}});' +
    '})();'
  );
}
