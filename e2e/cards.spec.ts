import { readFileSync } from 'node:fs';
import { expect, heading, openBoard, test } from './fixtures';

type Content = { type: string } & Record<string, unknown>;

/**
 * The samples come from the skill's reference rather than a copy here: the agent builds cards from
 * that file, so every documented example has to be accepted by the server and render in a browser.
 */
function documentedSamples(): Content[] {
  const doc = readFileSync(new URL('../skills/board-display/references/card-types.md', import.meta.url), 'utf8');
  return [...doc.matchAll(/```json\r?\n([\s\S]*?)```/g)]
    .map((match) => JSON.parse(match[1] ?? 'null') as unknown)
    .filter((value): value is Content => typeof value === 'object' && value !== null && typeof (value as Content).type === 'string');
}

function documentedTypes(): string[] {
  const doc = readFileSync(new URL('../skills/board-display/references/card-types.md', import.meta.url), 'utf8');
  return [...doc.matchAll(/^## (\w+)\r?$/gm)].map((match) => match[1] ?? '');
}

test('renders one card of every documented type', async ({ page, mcp, board }) => {
  const samples = documentedSamples();
  const types = documentedTypes();
  expect(new Set(samples.map((s) => s.type))).toEqual(new Set(types));

  const cards = samples.map((content, i) => ({
    id: `${content.type}-${i}`,
    title: `Carte ${content.type} ${i}`,
    span: 6,
    size: content.type === 'chart' || content.type === 'figure' ? 'lg' : 'md',
    content,
  }));
  await mcp('board_apply', { board, title: 'Tous les types', cards });

  await openBoard(page, board);
  await expect(page.getByText('Board illisible')).toHaveCount(0);
  // Heavy bodies (charts, figures, maps) render once scrolled into view: bring each card in first.
  for (const card of cards) {
    await heading(page, card.title).scrollIntoViewIfNeeded();
    await expect(heading(page, card.title)).toBeVisible();
  }

  // Renderer-specific evidence that each type drew its content, not only its envelope.
  await expect(page.getByRole('table').first()).toBeVisible();
  await expect(page.locator('svg.recharts-surface').first()).toBeVisible();
  await expect(page.locator('math').first()).toBeAttached();
  await expect(page.getByRole('img', { name: /Unit circle with the vector/ })).toBeVisible();
  await expect(page.getByRole('img', { name: /^CPU :/ })).toBeVisible();
  await expect(page.getByRole('log')).toContainText('Connection reset by peer');
  await expect(page.getByRole('group', { name: 'In progress (1)' })).toContainText('Fix login redirect');
  await expect(page.getByText('Certificate expires in 6 days')).toBeVisible();
  await expect(page.getByText('replica lag 4 s')).toBeVisible();
  await expect(page.getByText('Deploy v2.4.1')).toBeVisible();
});
