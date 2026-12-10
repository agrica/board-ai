import { isProblem } from '@/components/board/filter';
import { chartColumns } from './chart-shapes';
import type { BoardT, CardT } from './schema';

/**
 * Board exports: Markdown for notes (Obsidian, a wiki, a PR description, a model's context) and CSV
 * for spreadsheets. Pure functions over a board, shared by the export route, board_snapshot and the
 * MCP prompts, so every way out of the board shows the same thing.
 */

export interface MarkdownOptions {
  /** Only this section's cards (with the section heading). */
  section?: string;
  /** Only cards the "Problèmes" view would show (warnings, errors, stale cards). */
  onlyIssues?: boolean;
  /** Only these cards, in board order. */
  cards?: string[];
  /** Page URL written in the frontmatter. */
  url?: string;
  /** YAML frontmatter with the board's identity (default true). */
  frontmatter?: boolean;
  /** Clock for staleness, for tests. */
  now?: number;
}

type Content<T extends CardT['content']['type']> = Extract<CardT['content'], { type: T }>;
type Scalar = string | number | boolean | null | undefined;

/** One line of text: a newline inside a heading or a list item would end it. */
const line = (text: string) => text.replace(/\s*[\r\n]+\s*/g, ' ').trim();

/** A GFM table cell: a pipe would split the cell and a newline would end the row. */
export function cell(value: Scalar): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n|\r/g, '<br>');
}

const RULE = { start: ':---', center: ':---:', end: '---:' } as const;

const tableRow = (cells: string[]) => '| ' + cells.join(' | ') + ' |';

export function table(headers: string[], rows: Scalar[][], align?: ('start' | 'center' | 'end' | undefined)[]): string {
  return [tableRow(headers.map(cell)), tableRow(headers.map((_, i) => RULE[align?.[i] ?? 'start'])), ...rows.map((r) => tableRow(r.map(cell)))].join('\n');
}

/** A fence longer than any backtick run in the code, so the code cannot close it. */
function fence(code: string, language = ''): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = '`'.repeat(longest + 1);
  return ticks + language + '\n' + code + '\n' + ticks;
}

/** Obsidian callouts; other renderers show them as ordinary quotes, which still reads well. */
function callout(kind: string, title: string, body?: string): string {
  const rest = body ? body.split(/\r?\n/).map((l) => (l ? '> ' + l : '>')) : [];
  return ['> [!' + kind + '] ' + line(title), ...rest].join('\n');
}

const CALLOUT = { info: 'info', success: 'success', warning: 'warning', error: 'danger' } as const;
const STATUS_WORD: Record<string, string> = { ok: 'OK', warning: 'Attention', error: 'Erreur', info: 'Info', unknown: 'Inconnu' };
const status = (s: string | undefined) => (s ? (STATUS_WORD[s] ?? s) : '');
/** Only web links become Markdown links: card: and board: links mean nothing outside the board. */
function link(label: string, href?: string): string {
  const text = line(label);
  if (!href || !/^https?:\/\//i.test(href)) return text;
  return '[' + text.replace(/[[\]]/g, (m) => '\\' + m) + '](' + href.replace(/[()\s]/g, (m) => encodeURIComponent(m)) + ')';
}

function formatCell(value: Scalar, format?: string): Scalar {
  if (format === 'percent' && typeof value === 'number') return Math.round(value * 1000) / 10 + ' %';
  if (format === 'status' && typeof value === 'string') return status(value);
  return value;
}

const join = (parts: (string | false | undefined | null)[], sep: string) => parts.filter(Boolean).join(sep);

function kpi(c: Content<'kpi'>): string {
  const head = join(['**' + c.value + (c.unit ? ' ' + c.unit : '') + '**', c.delta && '(' + c.delta.value + ')', c.status && '· ' + status(c.status)], ' ');
  return join([head, c.caption], '\n\n');
}

/** Children under their parent as a nested list; nodes whose parent is missing become roots. */
function tree(c: Content<'tree'>): string {
  const ids = new Set(c.nodes.map((n) => n.id));
  const children = new Map<string | undefined, Content<'tree'>['nodes']>();
  for (const node of c.nodes) {
    const parent = node.parent && ids.has(node.parent) ? node.parent : undefined;
    children.set(parent, [...(children.get(parent) ?? []), node]);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | undefined, depth: number) => {
    for (const node of children.get(parent) ?? []) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      const extra = join([node.meta, node.status && status(node.status)], ' · ');
      out.push('  '.repeat(depth) + '- ' + link(node.label, node.href) + (extra ? ' — ' + extra : ''));
      walk(node.id, depth + 1);
    }
  };
  walk(undefined, 0);
  return out.join('\n');
}

/** A figure cannot be drawn in text: its description, what it is made of and its labels. */
function figure(c: Content<'figure'>): string {
  const kinds = new Map<string, number>();
  for (const s of c.shapes) kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1);
  const shapes = [...kinds].map(([k, n]) => n + ' ' + k).join(', ');
  const labels = c.shapes.flatMap((s) => (s.kind === 'text' ? [s.text] : s.label ? [s.label] : []));
  const map = c.view.geo ? ' (carte ' + (c.view.geo.region ?? 'world') + ')' : '';
  return join(
    [
      '*Figure' + map + ' : ' + (c.description ? line(c.description) : shapes || 'vide') + '.*',
      c.description && shapes && 'Formes : ' + shapes + '.',
      labels.length > 0 && 'Libellés : ' + labels.map(line).join(', ') + '.',
    ],
    '\n\n',
  );
}

const show = (v: unknown) => (v === undefined ? '—' : Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Oui' : 'Non') : String(v));

function prompt(c: Content<'prompt'>): string {
  const fields = c.fields.map((f) => '- ' + line(f.label) + (f.options ? ' (' + f.options.join(' / ') + ')' : '')).join('\n');
  const answer = c.answer
    ? callout('success', 'Réponse (' + c.answer.at + ')', c.fields.map((f) => line(f.label) + ' : ' + show(c.answer!.values[f.id])).join('\n'))
    : '*En attente de réponse.*';
  return [c.question, fields, answer].join('\n\n');
}

function quiz(c: Content<'quiz'>): string {
  return c.questions
    .map((q, n) =>
      [
        n + 1 + '. ' + q.prompt,
        ...(q.choices ?? []).map((choice) => '   - ' + line(choice)),
        // A folded callout: the answer stays hidden until opened, as on the board.
        callout('question-', 'Réponse', join([q.answer, q.explanation], '\n\n')).replace(/^/gm, '   '),
      ].join('\n'),
    )
    .join('\n\n');
}

/** The body of one card in Markdown, by content type. */
export function cardBody(card: CardT): string {
  const c = card.content;
  switch (c.type) {
    case 'kpi':
      return kpi(c);
    case 'markdown':
      return c.markdown;
    case 'math':
      return join(['$$\n' + c.latex + '\n$$', c.caption], '\n\n');
    case 'code':
      return join([c.filename && '`' + c.filename + '`', fence(c.code, c.diff ? 'diff' : (c.language ?? ''))], '\n\n');
    case 'alert':
      return callout(CALLOUT[c.status], c.message, c.description);
    case 'table':
      return c.rows.length
        ? table(
            c.columns.map((col) => col.header),
            c.rows.map((row) => c.columns.map((col) => formatCell(row[col.key], col.format))),
            c.columns.map((col) => col.align),
          )
        : '*Aucune ligne.*';
    case 'chart': {
      const rows = cardRows(card)!;
      return join(['*Graphique ' + c.kind + (c.unit ? ' (' + c.unit + ')' : '') + ', ' + c.data.length + ' point(s).*', rows.rows.length > 0 && table(rows.headers, rows.rows)], '\n\n');
    }
    case 'metadata':
      return table(['Clé', 'Valeur'], c.items.map((i) => [i.label, i.value]));
    case 'status':
      return table(['Élément', 'État', 'Détail'], c.items.map((i) => [i.label, status(i.status), i.detail]));
    case 'list':
      return c.items
        .map((i, n) => (c.ordered ? n + 1 + '.' : '-') + ' ' + link(i.label, i.href) + (i.description ? ' — ' + line(i.description) : '') + (i.meta ? ' (' + line(i.meta) + ')' : '') + (i.status ? ' · ' + status(i.status) : ''))
        .join('\n');
    case 'progress':
      return c.items
        .map((i) => {
          const max = i.max ?? 100;
          return '- ' + line(i.label) + ' : ' + (i.valueLabel ?? i.value + ' / ' + max) + ' (' + Math.round((i.value / max) * 100) + ' %)' + (i.status ? ' · ' + status(i.status) : '');
        })
        .join('\n');
    case 'gauge':
      return c.items.map((i) => '- ' + line(i.label) + ' : ' + i.value + (i.unit ? ' ' + i.unit : '') + ' (' + (i.min ?? 0) + ' – ' + (i.max ?? 100) + ')' + (i.caption ? ' — ' + line(i.caption) : '')).join('\n');
    case 'timeline':
      return c.events
        .map(
          (e) =>
            '- **' + line(e.time) + '** ' + line(e.label) + (e.end ? ' (→ ' + e.end + ')' : '') + (e.lane ? ' [' + line(e.lane) + ']' : '') + (e.description ? ' — ' + line(e.description) : '') + (e.status ? ' · ' + status(e.status) : ''),
        )
        .join('\n');
    case 'log':
      return fence(c.lines.map((l) => join([l.time, l.level && '[' + l.level + ']', l.text], ' ')).join('\n'), 'text');
    case 'kanban':
      return c.columns
        .map((col) => {
          const items = c.items.filter((i) => i.column === col.id);
          return ['**' + line(col.label) + '** (' + items.length + ')', ...items.map((i) => '- ' + link(i.label, i.href) + (i.meta ? ' (' + line(i.meta) + ')' : ''))].join('\n');
        })
        .join('\n\n');
    case 'figure':
      return figure(c);
    case 'prompt':
      return prompt(c);
    case 'quiz':
      return quiz(c);
    case 'tree':
      return tree(c);
  }
}

function cardMarkdown(card: CardT): string {
  const meta = join([card.subtitle && line(card.subtitle), card.tone !== undefined && card.tone !== 'neutral' && card.tone, card.source && 'source : ' + line(card.source), 'mis à jour ' + card.updatedAt], ' · ');
  return ['### ' + line(card.title), '*' + meta + '*', cardBody(card)].join('\n\n');
}

/** YAML double-quoted scalars are JSON strings, so JSON.stringify escapes them correctly. */
const yaml = (value: string | number) => (typeof value === 'number' ? String(value) : JSON.stringify(value));

/** The cards an export keeps, in board order. */
export function selectCards(board: BoardT, opts: Pick<MarkdownOptions, 'section' | 'onlyIssues' | 'cards' | 'now'> = {}): CardT[] {
  return board.cards.filter(
    (c) =>
      (opts.section === undefined || c.section === opts.section) &&
      (opts.cards === undefined || opts.cards.includes(c.id)) &&
      (!opts.onlyIssues || isProblem(c, opts.now ?? Date.now())),
  );
}

/** The board as Markdown: frontmatter, title, then cards grouped by section in board order. */
export function toMarkdown(board: BoardT, opts: MarkdownOptions = {}): string {
  const cards = selectCards(board, opts);
  const out: string[] = [];
  if (opts.frontmatter !== false) {
    const fields: [string, string | number | undefined][] = [
      ['title', board.title],
      ['board', board.id],
      ['version', board.version],
      ['updated', board.updatedAt],
      ['url', opts.url],
      ['section', opts.section],
    ];
    out.push(['---', ...fields.filter(([, v]) => v !== undefined).map(([k, v]) => k + ': ' + yaml(v!)), '---'].join('\n'));
  }
  out.push('# ' + line(board.title));
  if (board.subtitle) out.push(line(board.subtitle));
  const known = new Set(board.sections.map((s) => s.id));
  // Cards without a (known) section come first, as on the page.
  out.push(...cards.filter((c) => c.section === undefined || !known.has(c.section)).map(cardMarkdown));
  for (const section of board.sections) {
    const inSection = cards.filter((c) => c.section === section.id);
    if (!inSection.length) continue;
    out.push('## ' + line(section.title), ...(section.description ? [line(section.description)] : []), ...inSection.map(cardMarkdown));
  }
  if (!cards.length) out.push(opts.onlyIssues ? '*Aucun problème.*' : '*Aucune carte.*');
  return out.join('\n\n') + '\n';
}

// ---------- CSV ----------

/**
 * Spreadsheets run a cell that starts with = + - @ (or a tab or carriage return) as a formula:
 * board data comes from commands and agents, so such text is prefixed with ' to stay text.
 * Numbers are written as numbers, a negative one included.
 */
export function csvCell(value: Scalar, delimiter = ','): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  // ";", "," and tab are quoted whatever the delimiter: Excel splits a .csv on its locale's list
  // separator (";" in French), and an unquoted "x;=HYPERLINK(...)" would become a formula cell there.
  // Excel honours the quotes under any separator.
  return text.includes(delimiter) || /[",;\t\r\n]/.test(text) || text !== text.trim() ? '"' + text.replace(/"/g, '""') + '"' : text;
}

/** Header row and data rows of a card that holds records; null for content with no table shape. */
export function cardRows(card: CardT): { headers: string[]; rows: Scalar[][] } | null {
  const c = card.content;
  switch (c.type) {
    case 'table':
      return { headers: c.columns.map((col) => col.header), rows: c.rows.map((row) => c.columns.map((col) => row[col.key])) };
    case 'chart':
    {
      const columns = chartColumns(c);
      return { headers: columns.map((col) => col.label), rows: c.data.map((row) => columns.map((col) => row[col.key])) };
    }
    case 'metadata':
      return { headers: ['label', 'value'], rows: c.items.map((i) => [i.label, i.value]) };
    case 'status':
      return { headers: ['label', 'status', 'detail', 'updatedAt'], rows: c.items.map((i) => [i.label, i.status, i.detail, i.updatedAt]) };
    case 'list':
      return { headers: ['label', 'description', 'meta', 'status', 'href'], rows: c.items.map((i) => [i.label, i.description, i.meta, i.status, i.href]) };
    case 'progress':
      return { headers: ['label', 'value', 'max', 'status'], rows: c.items.map((i) => [i.label, i.value, i.max ?? 100, i.status]) };
    case 'gauge':
      return { headers: ['label', 'value', 'min', 'max', 'unit'], rows: c.items.map((i) => [i.label, i.value, i.min ?? 0, i.max ?? 100, i.unit]) };
    case 'timeline':
      return { headers: ['time', 'label', 'description', 'status', 'start', 'end', 'lane'], rows: c.events.map((e) => [e.time, e.label, e.description, e.status, e.start, e.end, e.lane]) };
    case 'log':
      return { headers: ['time', 'level', 'text'], rows: c.lines.map((l) => [l.time, l.level, l.text]) };
    case 'kanban':
      return { headers: ['column', 'label', 'description', 'meta', 'status', 'href'], rows: c.items.map((i) => [i.column, i.label, i.description, i.meta, i.status, i.href]) };
    case 'tree':
      return { headers: ['id', 'parent', 'label', 'meta', 'status', 'href'], rows: c.nodes.map((n) => [n.id, n.parent, n.label, n.meta, n.status, n.href]) };
    case 'kpi':
      return c.sparkline?.length ? { headers: ['index', 'value'], rows: c.sparkline.map((v, i) => [i + 1, v]) } : null;
    default:
      return null;
  }
}

/** One card's records as CSV (RFC 4180: CRLF line ends, quoted fields), or null when the card has no records. */
export function toCsv(card: CardT, opts: { delimiter?: string } = {}): string | null {
  const data = cardRows(card);
  if (!data) return null;
  const delimiter = opts.delimiter ?? ',';
  return [data.headers, ...data.rows].map((r) => r.map((v) => csvCell(v, delimiter)).join(delimiter)).join('\r\n') + '\r\n';
}
