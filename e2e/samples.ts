import { readFileSync } from 'node:fs';

export type Content = { type: string } & Record<string, unknown>;

/** Every documented card example of the skill (card-types.md), as cards ready for board_apply. */
export function documentedCards(): Array<{ id: string; title: string; span: number; size: string; content: Content }> {
  const doc = readFileSync(new URL('../skills/board-display/references/card-types.md', import.meta.url), 'utf8');
  return [...doc.matchAll(/```json\r?\n([\s\S]*?)```/g)]
    .map((match) => JSON.parse(match[1] ?? 'null') as unknown)
    .filter((value): value is Content => typeof value === 'object' && value !== null && typeof (value as Content).type === 'string')
    .map((content, i) => ({
      id: `${content.type}-${i}`,
      title: `Carte ${content.type} ${i}`,
      span: 6,
      size: content.type === 'chart' || content.type === 'figure' ? 'lg' : 'md',
      content,
    }));
}
