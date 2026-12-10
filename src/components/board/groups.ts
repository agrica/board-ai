import type { BoardT, CardT } from '@/lib/board/schema';
import { ID_PATTERN } from '@/lib/board/schema-plain';

/**
 * Tabbed groups: cards of one section that share an envelope `group` render as one block with a tab per card.
 * Envelope fields are read structurally (not through the schema type) so the board UI keeps working with boards
 * written before the field existed and with cards whose group is malformed.
 */

export type Block = { kind: 'card'; card: CardT } | { kind: 'group'; id: string; cards: CardT[] };

export function cardGroup(card: CardT): string | undefined {
  const group = (card as { group?: unknown }).group;
  return typeof group === 'string' && group !== '' ? group : undefined;
}

/**
 * Splits one section's cards into blocks, each group at the position of its first card. A group reduced to one card
 * (its siblings removed or filtered out) renders as a plain card: a strip with a single tab only adds noise.
 */
export function toBlocks(cards: CardT[], flatten = false): Block[] {
  const blocks: Block[] = [];
  const groups = new Map<string, CardT[]>();
  for (const card of cards) {
    const group = flatten ? undefined : cardGroup(card);
    if (group === undefined) {
      blocks.push({ kind: 'card', card });
      continue;
    }
    const members = groups.get(group);
    if (members) members.push(card);
    else {
      const created = [card];
      groups.set(group, created);
      blocks.push({ kind: 'group', id: group, cards: created });
    }
  }
  return blocks.map((block) => (block.kind === 'group' && block.cards.length === 1 ? { kind: 'card', card: block.cards[0] as CardT } : block));
}

/** The selected tab when it is still in the group (it may have been removed or filtered out), else the first. */
export function activeCard(cards: CardT[], selected: string | undefined): CardT {
  return cards.find((card) => card.id === selected) ?? (cards[0] as CardT);
}

/** A group is as wide as its widest card, so no tab is squeezed below the width it was written for. */
export function blockSpan(block: Block, fallback: number): number {
  return block.kind === 'card' ? (block.card.span ?? fallback) : Math.max(...block.cards.map((card) => card.span ?? fallback));
}

const TAB_PREFIX = 'tab.';

/** Reads ?tab.<group>=<card> pairs; values that cannot be card ids are dropped. */
export function readTabs(search: string | URLSearchParams): Record<string, string> {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;
  const tabs: Record<string, string> = {};
  for (const [key, value] of params) {
    if (key.startsWith(TAB_PREFIX) && ID_PATTERN.test(value)) tabs[key.slice(TAB_PREFIX.length)] = value;
  }
  return tabs;
}

/** Writes one group's tab into a query string, leaving every other parameter as it was. */
export function writeTab(search: string, group: string, card: string): string {
  const params = new URLSearchParams(search);
  params.set(TAB_PREFIX + group, card);
  return `?${params.toString()}`;
}

/** Where a card sits, so a link to a card inside a group can open its tab. */
export function groupOf(board: BoardT | null, cardId: string): string | undefined {
  const card = board?.cards.find((c) => c.id === cardId);
  return card ? cardGroup(card) : undefined;
}
