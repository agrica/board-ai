// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CardT } from '@/lib/board/schema';
import { formatters } from '@/lib/i18n/format';
import { messagesFor } from '@/lib/i18n/messages';
import { LocaleProvider } from '@/lib/i18n/react';
import { ackTime } from './ack';
import { CardView } from './card-view';
import { chartSummary } from './chart-data';
import { formatValue } from './prompt';
import { notificationText } from './use-notify';

/*
 * With ?lang=en the whole page, card bodies included, speaks English: every documented card type is rendered under
 * the English locale and the markup (text, aria-labels, titles) must hold none of the French interface words.
 */

vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: (await import('@/test/sized-recharts')).SizedContainer,
}));

// Resolve the async mock once up front: lazy bodies importing it at the same moment can otherwise see an empty mock.
beforeAll(async () => {
  await import('recharts');
});

afterEach(cleanup);

beforeAll(async () => {
  await Promise.all([import('./chart'), import('./math'), import('./gauge'), import('./figure')]);
});

/** French words of the card frame and bodies: none may show on an English page. */
const FRENCH = [
  'Mis à jour', 'Responsable', 'Erreur', 'Séries affichées', 'Périmé', 'Détails', 'Attention', 'Inconnu', 'Tout va bien',
  'À surveiller', 'Problème', 'Acquitter', 'Acquittée', 'Tout afficher', 'masquée', 'masquées', 'Graphique', 'Affichage simplifié',
  'sur une échelle', 'Formule invalide', 'En dessous', 'Arbre vide', 'Aucune ligne', 'Vide', 'maintenant', 'frise', 'Autres',
  'Envoyer', 'Choisir', 'Répondre à Claude', 'Voir la réponse', 'Bonne réponse', 'Précédente', 'Suivante', 'Réponse', 'Juste',
  'Faux', 'Figure de', 'pays colorés', 'DÉBOGAGE', 'ERREUR', 'événement', 'élément', 'éléments', 'dernière valeur',
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole words, case-sensitive: "Vide" must not match "provide", nor "Attention" the English "Needs attention". */
const found = (html: string, allowed: string) =>
  FRENCH.filter((word) => {
    const re = new RegExp(`(^|[^\\p{L}])${escape(word)}($|[^\\p{L}])`, 'u');
    // A word the card's own data holds (a French example label) is content, not interface text.
    return re.test(html) && !re.test(allowed);
  });

/**
 * Every content example of the skill's card-types.md, as e2e/samples.ts documentedCards() reads them (that helper
 * resolves the file from import.meta.url, which happy-dom's URL cannot read).
 */
function documentedContents(): Array<{ type: string }> {
  const doc = readFileSync(path.join(process.cwd(), 'skills/board-display/references/card-types.md'), 'utf8');
  return [...doc.matchAll(/```json\r?\n([\s\S]*?)```/g)]
    .map((match) => JSON.parse(match[1] ?? 'null') as unknown)
    .filter((value): value is { type: string } => typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string');
}

const OLD = '2020-01-01T00:00:00Z';
const AT = '2026-12-10T08:00:00Z';
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ t: `t${i}`, a: i }));

/** The documented cards, with every frame feature on (owner, tone, staleness, drill-down), plus the edge states. */
function cards(updatedAt: string): CardT[] {
  const documented = documentedContents().map((content, i) => ({
    id: `${content.type}-${i}`,
    content,
    size: 'md',
    title: `Card ${i}`,
    owner: 'ops',
    detail: 'other',
    tone: i % 2 ? 'warning' : 'success',
    ...(i % 3 === 0 ? { staleAfter: 60, updatedAt: OLD } : { updatedAt }),
  })) as unknown as CardT[];
  const extra: CardT[] = [
    { id: 'big-table', title: 'Big', updatedAt, content: { type: 'table', columns: [{ key: 'a', header: 'A', format: 'number' }], rows: rows(250) } },
    { id: 'big-log', title: 'Log', updatedAt, content: { type: 'log', lines: Array.from({ length: 250 }, (_, i) => ({ text: `line ${i}`, level: i % 2 ? 'error' : 'debug' })) } },
    { id: 'empty-log', title: 'Empty log', updatedAt, content: { type: 'log', lines: [] } },
    { id: 'thin', title: 'Thin', updatedAt, content: { type: 'chart', kind: 'line', x: 't', series: [{ key: 'a' }, { key: 'b' }], data: rows(400) } },
    { id: 'bad-math', title: 'Bad', updatedAt, content: { type: 'math', latex: '\\frac{a' } },
    { id: 'empty-tree', title: 'Tree', updatedAt, content: { type: 'tree', nodes: [] } },
    {
      id: 'closed-tree', title: 'Closed', updatedAt,
      content: { type: 'tree', nodes: [{ id: 'r', label: 'root' }, { id: 'k', label: 'kid', parent: 'r', isOpen: false }, { id: 'g', label: 'leaf', parent: 'k', status: 'error' }] },
    },
    { id: 'kanban-empty', title: 'Kanban', updatedAt, content: { type: 'kanban', columns: [{ id: 'todo', label: 'Todo', status: 'unknown' }], items: [] } },
    { id: 'timeline-lanes', title: 'Lanes', updatedAt, content: { type: 'timeline', scale: 'time', events: [{ time: AT, label: 'x', lane: 'A' }, { time: '2026-12-10T09:00:00Z', label: 'y' }] } },
    { id: 'quiz-all', title: 'Quiz', updatedAt, content: { type: 'quiz', questions: [{ id: 'q', prompt: '2+2?', choices: ['3', '4'], answer: '4' }] } },
  ];
  return [...documented, ...extra];
}

/** Every ack id acknowledged on one card, so the "acknowledged at" text shows too. */
const ACKS = [{ card: 'big-log', kind: 'ack' as const, at: AT, item: undefined }];

function Board({ list, wrap }: { list: CardT[]; wrap: (node: ReactNode) => ReactNode }) {
  return <>{wrap(list.map((card) => <CardView key={card.id} card={card} board="main" acks={ACKS as never} onAck={async () => true} />))}</>;
}

async function renderAll(wrap: (node: ReactNode) => ReactNode) {
  const first = cards(AT);
  const view = render(<Board list={first} wrap={wrap} />);
  // The heavy bodies load on demand; stale cards turn stale after mount.
  await waitFor(() => {
    expect(view.container.querySelector('math')).toBeTruthy();
    expect(view.container.querySelectorAll('svg[role="img"]').length).toBeGreaterThan(3);
  });
  // A new stamp marks the cards as just updated.
  view.rerender(<Board list={cards('2026-12-10T08:05:00Z')} wrap={wrap} />);
  await act(async () => {});
  for (const button of screen.queryAllByRole('button', { name: /^(Show the answer|Voir la réponse)$/ })) act(() => fireEvent.click(button));
  const allowed = JSON.stringify(first.map((c) => c.content));
  return { html: view.container.innerHTML, allowed };
}

describe('card renderers under the English locale', () => {
  it('render every documented card type without French interface words', async () => {
    const { html, allowed } = await renderAll((node) => <LocaleProvider locale="en">{node}</LocaleProvider>);
    expect(found(html, allowed)).toEqual([]);
    for (const text of ['Updated', 'Owner: ops', 'Details →', 'Stale for', 'Show all', 'Series shown', 'Simplified view', 'Invalid formula', 'Below: Error', 'Empty tree.', 'No line yet.', 'Acknowledge', 'Right answer']) {
      expect(html).toContain(text);
    }
  });

  it('keep French by default, which the check above would catch', async () => {
    const { html, allowed } = await renderAll((node) => node);
    expect(found(html, allowed)).toEqual(expect.arrayContaining(['Mis à jour', 'Responsable', 'Périmé', 'Détails', 'Séries affichées', 'Tout afficher', 'Formule invalide']));
  });
});

describe('pure helpers take the messages and formatters of the page language', () => {
  const en = messagesFor('en');
  const f = formatters('en');

  it('summarizes a chart in English with English numbers', () => {
    const chart = { type: 'chart', kind: 'line', x: 't', unit: 'ms', series: [{ key: 'a', label: 'p50' }], data: [{ t: 'mon', a: 1234.5 }, { t: 'tue', a: 2 }] } as const;
    expect(chartSummary(chart as never, en.chart, f)).toBe('Line chart, 2 points from mon to tue. p50: min 2 ms, max 1,234.5 ms, last value 2 ms.');
    expect(chartSummary({ ...chart, data: [] } as never, en.chart, f)).toBe('Line chart with no data.');
    expect(chartSummary(chart as never)).toContain('Graphique en courbes');
  });

  it('words notifications, prompt answers and ack times in English', () => {
    const card = { id: 'a', title: 'A', updatedAt: AT, content: { type: 'markdown', markdown: '' } } as CardT;
    expect(notificationText('Project', [card], en.notification).title).toBe('Project: error');
    expect(notificationText('Project', [card, { ...card, id: 'b' }], en.notification).title).toBe('Project: 2 cards in error');
    expect(formatValue(undefined, true, en.prompt, f)).toBe('Yes');
    expect(formatValue(undefined, 1234.5, en.prompt, f)).toBe('1,234.5');
    expect(ackTime(AT, f)).toMatch(/^\d{2}:\d{2}\s?(AM|PM)$/);
  });
});
