import { expect, heading, openBoard, test } from './fixtures';

const cards = [
  { id: 'api', title: 'API saine', content: { type: 'kpi', value: 200, status: 'ok' } },
  { id: 'queue', title: 'File bloquée', content: { type: 'status', items: [{ label: 'Queue', status: 'error', detail: '312 messages' }] } },
  { id: 'disk', title: 'Disque', content: { type: 'progress', items: [{ label: 'C:', value: 40 }] } },
];

test('wall mode hides the navigation and the filters', async ({ page, mcp, board }) => {
  await mcp('board_apply', { board, title: 'Écran mural', cards });

  await openBoard(page, board);
  await expect(page.getByRole('link', { name: 'Board AI' })).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Cartes affichées' })).toBeVisible();

  await openBoard(page, board, '?wall=1');
  await expect(page.getByRole('heading', { level: 1, name: 'Écran mural' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Plein écran' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Board AI' })).toHaveCount(0);
  await expect(page.getByRole('radiogroup', { name: 'Cartes affichées' })).toHaveCount(0);
  await expect(page.getByRole('searchbox')).toHaveCount(0);
  await expect(heading(page, 'API saine')).toBeVisible();
});

test('the "Problèmes" filter hides cards that are fine', async ({ page, mcp, board }) => {
  await mcp('board_apply', { board, title: 'Filtre', cards });
  await openBoard(page, board);

  await page.getByRole('radiogroup', { name: 'Cartes affichées' }).getByRole('radio', { name: 'Problèmes (1)' }).click();

  await expect(heading(page, 'File bloquée')).toBeVisible();
  await expect(heading(page, 'API saine')).toHaveCount(0);
  await expect(heading(page, 'Disque')).toHaveCount(0);
  await expect(page.getByText('2 cartes masquées')).toBeVisible();
  await expect(page).toHaveURL(/[?&]only=issues/);

  // The filter lives in the URL, so a reload keeps it.
  await page.reload();
  await expect(heading(page, 'File bloquée')).toBeVisible();
  await expect(heading(page, 'API saine')).toHaveCount(0);
});
