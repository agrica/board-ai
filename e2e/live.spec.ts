import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { boardsDir, expect, heading, isSameDocument, markDocument, openBoard, test } from './fixtures';

const kpi = (value: number) => ({ id: 'requests', title: 'Requêtes', content: { type: 'kpi', value, unit: 'req/s' } });
const log = { id: 'journal', title: 'Journal', content: { type: 'log', lines: [{ level: 'info', text: 'démarrage' }] } };

test('board_patch_cards updates the open page in place', async ({ page, mcp, board, sse }) => {
  await mcp('board_apply', { board, title: 'Direct', cards: [kpi(41), log] });
  await openBoard(page, board);
  await markDocument(page);

  await mcp('board_patch_cards', {
    board,
    patches: [
      { card: 'requests', content: { value: 97 } },
      { card: 'journal', ops: [{ op: 'append', path: 'lines', values: [{ level: 'warn', text: 'file pleine' }], keep: 50 }] },
    ],
  });

  await expect(page.getByText('97', { exact: true })).toBeVisible();
  await expect(page.getByRole('log')).toContainText('file pleine');
  await expect(page.getByRole('log')).toContainText('démarrage');
  // The change arrived as a "patch" event and was applied without reloading the document.
  await expect.poll(sse).toContain('patch');
  expect(await isSameDocument(page)).toBe(true);
});

test('a hand edit of the board file shows up live', async ({ page, mcp, board }) => {
  await mcp('board_apply', { board, title: 'Édition', cards: [kpi(1)] });
  await openBoard(page, board);
  await markDocument(page);

  const file = path.join(boardsDir(), `${board}.json`);
  const json = JSON.parse(await readFile(file, 'utf8')) as { cards: Array<{ title: string }> };
  const [card] = json.cards;
  if (!card) throw new Error('the board file has no card');
  card.title = 'Titre modifié à la main';
  await writeFile(file, JSON.stringify(json, null, 2));

  await expect(heading(page, 'Titre modifié à la main')).toBeVisible();
  await expect(heading(page, 'Requêtes')).toHaveCount(0);
  expect(await isSameDocument(page)).toBe(true);
});

test('restoring a saved version brings back a removed card', async ({ page, mcp, board }) => {
  await mcp('board_apply', {
    board,
    title: 'Historique',
    cards: [kpi(5), { id: 'note', title: 'Note importante', content: { type: 'markdown', markdown: 'À garder' } }],
  });
  await openBoard(page, board);
  await expect(heading(page, 'Note importante')).toBeVisible();

  await mcp('board_remove_cards', { board, cards: ['note'] });
  await expect(heading(page, 'Note importante')).toHaveCount(0);

  const history = await mcp('board_history', { board });
  const versions = (history.structuredContent?.versions ?? []) as Array<{ version: number; cardCount: number }>;
  // Newest first: the first two-card entry is the state the removal replaced.
  const before = versions.find((v) => v.cardCount === 2);
  if (!before) throw new Error(`no two-card version in ${JSON.stringify(versions)}`);
  await mcp('board_restore', { board, version: before.version });

  await expect(heading(page, 'Note importante')).toBeVisible();
  await expect(page.getByText('À garder')).toBeVisible();
});
