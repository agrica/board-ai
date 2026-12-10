import { BOARD_LINK, CARD_LINK } from '@/lib/board/schema-plain';

/** The DOM id of a card, so links and the detail drill-down can scroll to it. */
export const cardAnchor = (id: string) => `card-${id}`;

/**
 * Turns the board's own link forms into page URLs: card:<id> scrolls to a card of this board,
 * board:<id>[#<card>] opens another board (at a card). Any other href passes through, already checked by the schema.
 */
export function resolveHref(href: string): string {
  const card = CARD_LINK.exec(href);
  if (card) return `#${cardAnchor(card[1]!)}`;
  const board = BOARD_LINK.exec(href);
  if (board) return `/b/${board[1]}${board[2] ? `#${cardAnchor(board[2])}` : ''}`;
  return href;
}

export function resolveOptionalHref(href: string | undefined): string | undefined {
  return href === undefined ? undefined : resolveHref(href);
}

/** The drill-down link: "from" lets the detail board offer a way back to the board the user came from. */
export function detailHref(detail: { board: string; card?: string }, from: string | undefined): string {
  const query = from ? `?from=${encodeURIComponent(from)}` : '';
  return `/b/${detail.board}${query}${detail.card ? `#${cardAnchor(detail.card)}` : ''}`;
}
