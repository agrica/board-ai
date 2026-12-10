'use client';

import { VStack } from '@astryxdesign/core/Layout';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { createContext, useContext } from 'react';
import type { CardT } from '@/lib/board/schema';
import { useMessages } from '@/lib/i18n/react';
import { CardView } from './card-view';
import { isError, isProblem } from './filter';
import { activeCard } from './groups';
import type { Ack, AckHandler } from './use-feedback';

/**
 * What every card on the board needs besides its own data, given once by BoardView rather than threaded through
 * the grid, the sections and the tab blocks.
 */
export type BoardContextValue = {
  /** The board shown: card bodies post prompt answers to it and build drill-down links back to it. */
  board: string | undefined;
  /** A display nobody touches: cards drop their controls (ack buttons, forms, sliders). */
  isWall: boolean;
  /** The stream has been down long enough for the offline banner: an acknowledgement could not be sent. */
  isOffline: boolean;
  now: number | undefined;
  tabs: Record<string, string>;
  selectTab: (group: string, card: string) => void;
  /** Set on a wall screen: every group shows its tab number `rotation % tabs`, nobody being there to click. */
  rotation: number | undefined;
  acksFor: (card: string) => Ack[];
  /** The card's acknowledge handler; it resolves false when the server did not record the acknowledgement. */
  handlerFor: (card: string) => AckHandler;
};

const noop = () => {};
const noAck: AckHandler = async () => false;
const NO_ACKS: Ack[] = [];
export const BoardContext = createContext<BoardContextValue>({
  board: undefined,
  isWall: false,
  isOffline: false,
  now: undefined,
  tabs: {},
  selectTab: noop,
  rotation: undefined,
  acksFor: () => NO_ACKS,
  handlerFor: () => noAck,
});

/**
 * One card with what the board knows about it. `hasAnchor` is false where the grid cell around the card already
 * carries its id="card-<id>" (a duplicate id would make links ambiguous).
 */
export function CardSlot({ card, hasAnchor = true, isFill = false }: { card: CardT; hasAnchor?: boolean; isFill?: boolean }) {
  const { board, isWall, isOffline, acksFor, handlerFor } = useContext(BoardContext);
  // Offline the acknowledge buttons go away (acknowledgements already made still show): a click could not be sent.
  return <CardView card={card} board={board} isWall={isWall} acks={acksFor(card.id)} onAck={isOffline ? undefined : handlerFor(card.id)} hasAnchor={hasAnchor} isFill={isFill} />;
}

/** The strip's marker for a tab out of sight that needs attention: the user would not see its problem otherwise. */
function TabMarker({ card }: { card: CardT }) {
  const error = isError(card);
  const t = useMessages().card;
  // A glyph inside the dot tells an error from a warning without relying on its color (WCAG 1.4.1).
  return (
    <StatusDot
      variant={error ? 'error' : 'warning'}
      icon={error ? '!' : '?'}
      label={error ? t.tabError : t.tabWarning}
    />
  );
}

export function CardTabs({ group, cards }: { group: string; cards: CardT[] }) {
  const { tabs, selectTab, now, rotation } = useContext(BoardContext);
  const active = rotation === undefined ? activeCard(cards, tabs[group]) : (cards[rotation % cards.length] as CardT);
  return (
    <VStack gap={2}>
      <TabList role="tablist" size="sm" hasDivider value={active.id} onChange={(card) => selectTab(group, card)}>
        {cards.map((card) => (
          <Tab
            key={card.id}
            value={card.id}
            label={card.title}
            panelId={`tabpanel-${card.id}`}
            endContent={card.id !== active.id && isProblem(card, now) ? <TabMarker card={card} /> : undefined}
          />
        ))}
      </TabList>
      <VStack role="tabpanel" id={`tabpanel-${active.id}`} aria-label={active.title}>
        <CardSlot card={active} />
      </VStack>
    </VStack>
  );
}
