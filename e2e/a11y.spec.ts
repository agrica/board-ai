import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, heading, openBoard, test } from './fixtures';
import { documentedCards } from './samples';

/**
 * Accessibility audit with axe-core of the pages people actually look at: home, a board holding every
 * documented card type, the wall view, the presentation view, a drill-down page with its breadcrumb and a
 * tab group, and the embed view. Serious and critical violations fail
 * the run; minor and moderate ones are reported in the test output only.
 *
 * Documented exclusions: third-party markup we do not control, one axe rule inside one container each,
 * never a whole page. Our own components get fixed instead.
 */
const EXCLUSIONS: Array<{ rule: string; within: string; reason: string }> = [
  {
    rule: 'target-size',
    within: 'nav',
    reason:
      'Astryx TopNavHeading (@astryxdesign/core 0.7.22) stacks the "Board AI" superheading link right above the board title link, closer than 24 px; the markup and spacing are internal to the component.',
  },
];
const BLOCKING = new Set(['serious', 'critical']);
type Violation = Awaited<ReturnType<AxeBuilder['analyze']>>['violations'][number];

async function audit(page: Page, name: string) {
  // Lazy renderers (charts, KaTeX, maps) show an Astryx skeleton until they are near the screen and their
  // chunk has loaded. Auditing while some are still skeletons would check a different subset of renderers
  // on each run, and a chunk resolving during axe.run can make the results flaky: bring every one in and
  // wait until no skeleton is left.
  const skeletons = page.locator('.astryx-skeleton');
  await expect(async () => {
    if (await skeletons.count()) await skeletons.first().scrollIntoViewIfNeeded();
    await expect(skeletons).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
  // Drop the nodes an exclusion covers; a violation left without nodes is gone.
  const violations: Violation[] = [];
  for (const violation of results.violations) {
    const scopes = EXCLUSIONS.filter((e) => e.rule === violation.id).map((e) => e.within);
    const nodes: Violation['nodes'] = [];
    for (const node of violation.nodes) {
      const selector = node.target.at(-1);
      const isExcluded =
        scopes.length > 0 &&
        typeof selector === 'string' &&
        (await page.evaluate(({ selector: s, scopes: within }) => within.some((w) => document.querySelector(s)?.closest(w)), { selector, scopes }));
      if (!isExcluded) nodes.push(node);
    }
    if (nodes.length) violations.push({ ...violation, nodes });
  }
  const describe = (v: Violation) => `[${v.impact}] ${v.id}: ${v.help} → ${v.nodes.map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`).slice(0, 5).join(' | ')}`;
  const others = violations.filter((v) => !BLOCKING.has(v.impact ?? ''));
  if (others.length) test.info().annotations.push({ type: `axe (${name}, non-blocking)`, description: others.map(describe).join('\n') });
  expect(violations.filter((v) => BLOCKING.has(v.impact ?? '')).map(describe), `serious or critical axe violations on ${name}`).toEqual([]);
}

test('the home page has no serious accessibility violation', async ({ page, mcp, board }) => {
  await mcp('board_apply', { board, title: 'Accueil accessible', cards: [{ id: 'k', title: 'Indicateur', content: { type: 'kpi', value: 1 } }] });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Boards' })).toBeVisible();
  await audit(page, 'home');
});

test('a board with every card type has no serious accessibility violation', async ({ page, mcp, board }) => {
  const cards = documentedCards();
  await mcp('board_apply', {
    board,
    title: 'Tous les types, accessibles',
    sections: [{ id: 'first', title: 'Première partie' }, { id: 'second', title: 'Seconde partie' }],
    cards: cards.map((card, i) => ({ ...card, section: i < cards.length / 2 ? 'first' : 'second' })),
  });
  await openBoard(page, board);
  for (const card of cards) {
    await heading(page, card.title).scrollIntoViewIfNeeded();
    await expect(heading(page, card.title)).toBeVisible();
  }
  // Renderer evidence: the lazy bodies are drawn, not only their envelopes, before axe walks them.
  await expect(page.locator('svg.recharts-surface').first()).toBeVisible();
  await expect(page.locator('math').first()).toBeAttached();
  await audit(page, 'board');
});

test('the wall view has no serious accessibility violation', async ({ page, mcp, board }) => {
  await mcp('board_apply', { board, title: 'Mur accessible', cards: documentedCards().slice(0, 8) });
  await openBoard(page, board, '?wall=1');
  await expect(page.getByRole('heading', { level: 1, name: 'Mur accessible' })).toBeVisible();
  await audit(page, 'wall');
});

test('a drill-down page with a breadcrumb and a tab group, and its embed view, have no serious accessibility violation', async ({ page, mcp, board }) => {
  const parent = `${board}-parent`;
  await mcp('board_apply', { board: parent, title: 'Vue parente', cards: [{ id: 'd', title: 'Détail', content: { type: 'kpi', value: 1 }, detail: { board } }] });
  await mcp('board_apply', {
    board,
    title: 'Vue détaillée',
    sections: [{ id: 'ci', title: 'Intégration' }],
    cards: [
      { id: 'build', section: 'ci', group: 'pipeline', title: 'Build', content: { type: 'kpi', value: 'vert' } },
      { id: 'tests', section: 'ci', group: 'pipeline', title: 'Tests', content: { type: 'kpi', value: 1284, unit: 'tests' } },
      { id: 'note', section: 'ci', title: 'Note', content: { type: 'markdown', markdown: 'Texte **libre**.' } },
    ],
  });
  await openBoard(page, board, `?from=${parent}`);
  await expect(page.getByRole('link', { name: /Vue parente/ })).toBeVisible();
  await expect(page.getByRole('tablist').getByRole('tab')).toHaveCount(2);
  await audit(page, 'breadcrumb and tabs');

  await openBoard(page, board, '?embed=1');
  await expect(page.getByRole('heading', { level: 1, name: 'Vue détaillée' })).toBeVisible();
  await audit(page, 'embed');
});

test('the presentation view has no serious accessibility violation', async ({ page, mcp, board }) => {
  await mcp('board_apply', {
    board,
    title: 'Présentation accessible',
    sections: [{ id: 'idea', title: "L'idée" }, { id: 'practice', title: 'À vous' }],
    cards: documentedCards()
      .filter((card) => ['math', 'figure', 'quiz', 'markdown'].includes(card.content.type))
      .map((card, i) => ({ ...card, section: i % 2 ? 'practice' : 'idea' })),
  });
  // The presentation shows no live indicator: wait for the slide itself.
  await page.goto(`/b/${board}?present=1`);
  await expect(page.getByRole('heading', { level: 1, name: "L'idée" })).toBeVisible();
  await audit(page, 'present');
});
