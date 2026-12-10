import { readFile } from 'node:fs/promises';
import { expect, heading, openBoard, test } from './fixtures';

const textOf = (result: { content: Array<{ text?: string }> }) => result.content.map((c) => c.text ?? '').join('\n');

test('a prompt answered on the page reaches board_await_answer', async ({ page, mcp, board }) => {
  await mcp('board_put_cards', {
    board,
    cards: [
      {
        id: 'question',
        title: 'Votre choix',
        span: 6,
        content: {
          type: 'prompt',
          question: 'Quelle stratégie ?',
          fields: [
            { id: 'strategy', kind: 'choice', label: 'Stratégie', options: ['Big bang', 'Progressive'], required: true },
            { id: 'notes', kind: 'text', label: 'Remarques', max: 200 },
          ],
          submitLabel: 'Valider',
        },
      },
    ],
  });
  await openBoard(page, board);
  const waiting = mcp('board_await_answer', { board, card: 'question', timeoutSec: 20 });

  const form = page.getByRole('form', { name: 'Répondre à Claude' });
  await form.getByRole('radio', { name: 'Progressive' }).check();
  await form.getByRole('textbox', { name: 'Remarques' }).fill('après la démo');
  await form.getByRole('button', { name: 'Valider' }).click();

  const answer = textOf(await waiting);
  expect(answer).toContain('Progressive');
  expect(answer).toContain('après la démo');
  // The stored answer comes back live: the form turns read-only.
  await expect(page.getByRole('button', { name: 'Valider' })).toHaveCount(0);
  await expect(page.getByText('Progressive')).toBeVisible();
});

test('an acknowledged alert is reported by board_feedback and survives a reload', async ({ page, mcp, board }) => {
  await mcp('board_apply', {
    board,
    title: 'Acquittements',
    cards: [{ id: 'cert', title: 'Certificat', content: { type: 'alert', status: 'warning', message: 'Expire dans 6 jours' } }],
  });
  await openBoard(page, board);
  await page.getByRole('button', { name: /Acquitter/ }).click();
  await expect(page.getByText(/Acquittée à \d\d:\d\d/)).toBeVisible();

  await expect.poll(async () => textOf(await mcp('board_feedback', { board }))).toContain('"card":"cert"');
  await page.reload();
  await expect(page.getByText(/Acquittée à/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Acquitter/ })).toHaveCount(0);
});

test('cards sharing a group show as tabs and the open tab lives in the URL', async ({ page, mcp, board }) => {
  await mcp('board_apply', {
    board,
    title: 'Onglets',
    sections: [{ id: 'ci', title: 'Intégration' }],
    cards: [
      { id: 'build', section: 'ci', group: 'pipeline', title: 'Build', content: { type: 'kpi', value: 'vert' } },
      { id: 'tests', section: 'ci', group: 'pipeline', title: 'Tests', content: { type: 'kpi', value: 1284, unit: 'tests' } },
    ],
  });
  await openBoard(page, board);
  const tabs = page.getByRole('tablist');
  await expect(tabs.getByRole('tab')).toHaveCount(2);
  await expect(tabs.getByRole('tab', { name: 'Build' })).toHaveAttribute('aria-selected', 'true');

  await tabs.getByRole('tab', { name: 'Tests' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Tests' })).toContainText(/1\s?284/);
  await expect(page).toHaveURL(/[?&]tab\.pipeline=tests/);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Tests' })).toHaveAttribute('aria-selected', 'true');
});

test('presentation mode moves through sections and follows Claude', async ({ page, mcp, board }) => {
  await mcp('board_apply', {
    board,
    title: 'Diaporama',
    sections: [{ id: 'one', title: 'Première' }, { id: 'two', title: 'Seconde' }],
    cards: [
      { id: 'a', section: 'one', title: 'Carte A', content: { type: 'markdown', markdown: 'Un' } },
      { id: 'b', section: 'two', title: 'Carte B', content: { type: 'markdown', markdown: 'Deux' } },
    ],
  });
  await page.goto(`/b/${board}?present=1`);
  await expect(page.getByRole('heading', { level: 1, name: 'Première' })).toBeVisible();
  await expect(page.getByText('1 / 2')).toBeVisible();

  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('heading', { level: 1, name: 'Seconde' })).toBeVisible();
  await expect(page.getByText('2 / 2')).toBeVisible();
  await expect(page).toHaveURL(/[?&]step=/);
  await page.getByRole('button', { name: 'Précédent' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Première' })).toBeVisible();

  // Claude presents a section: once the user hands control back, the page follows it.
  await mcp('board_configure', { board, present: { section: 'two', follow: true } });
  const follow = page.getByRole('button', { name: 'Suivre Claude' });
  // The button only appears once the push reaches the page over SSE: wait for it rather than branching
  // on an instant check, which skipped the click whenever the push landed late.
  await expect(follow).toBeVisible();
  await follow.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Seconde' })).toBeVisible();
});

test('embed mode shows only the chosen cards, without navigation', async ({ page, mcp, board }) => {
  await mcp('board_apply', {
    board,
    title: 'Intégration',
    cards: [
      { id: 'keep', title: 'Gardée', content: { type: 'kpi', value: 1 } },
      { id: 'drop', title: 'Écartée', content: { type: 'kpi', value: 2 } },
    ],
  });
  await openBoard(page, board, '?embed=1&cards=keep');
  await expect(heading(page, 'Gardée')).toBeVisible();
  await expect(heading(page, 'Écartée')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Board AI' })).toHaveCount(0);
  await expect(page.getByRole('searchbox')).toHaveCount(0);
});

test('the export menu downloads the board as Markdown', async ({ page, mcp, board }) => {
  await mcp('board_apply', { board, title: 'Export du board', cards: [{ id: 'k', title: 'Requêtes', content: { type: 'kpi', value: 42, unit: 'req/s' } }] });
  await openBoard(page, board);
  await page.getByRole('button', { name: 'Exporter' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /Markdown/ }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.md$/);
  const body = await readFile(await download.path(), 'utf8');
  expect(body).toContain('Export du board');
  expect(body).toContain('42');
});

test('?lang=en switches the interface and the document language', async ({ page, mcp, board }) => {
  await mcp('board_apply', { board, title: 'Language', cards: [{ id: 'k', title: 'Indicateur', content: { type: 'kpi', value: 1 } }] });
  await page.goto(`/b/${board}?lang=en`);
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'All' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  await page.goto(`/b/${board}`);
  await expect(page.getByText('En direct', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
});
