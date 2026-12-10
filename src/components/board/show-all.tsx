'use client';

import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { useState } from 'react';

/** Rows (table) or lines (log) drawn at first: enough for a card, and a 2000-row patch stays cheap to render. */
export const SHOWN_ROWS = 200;

/**
 * The first `limit` items unless the user asked for all. A log reads from its newest end (`from: 'end'`, the
 * default) so the oldest lines are hidden; a table keeps its first rows, which a ranking or a sort by severity puts
 * first. `offset` is the index of the first shown item in `items`.
 */
export function useShowAll<T>(items: readonly T[], { limit = SHOWN_ROWS, from = 'end' }: { limit?: number; from?: 'start' | 'end' } = {}) {
  const [isAll, setIsAll] = useState(false);
  const hidden = isAll ? 0 : Math.max(0, items.length - limit);
  const shown = hidden === 0 ? items : from === 'end' ? items.slice(hidden) : items.slice(0, limit);
  return { shown, hidden, offset: from === 'end' ? hidden : 0, isAll, showAll: () => setIsAll(true) };
}

/** `isOlder`: the hidden items are the oldest ones (a log); otherwise the wording names no order (a table). */
export function ShowAll({ hidden, onShowAll, isOlder = false }: { hidden: number; onShowAll: () => void; isOlder?: boolean }) {
  if (hidden <= 0) return null;
  const s = hidden > 1 ? 's' : '';
  const text = isOlder ? `${hidden} ligne${s} plus ancienne${s} masquée${s}` : `${hidden} ligne${s} de plus masquée${s}`;
  return (
    <HStack gap={2} align="center" wrap="wrap">
      <Text type="supporting" color="secondary">{text}</Text>
      <Button size="sm" variant="ghost" label="Tout afficher" onClick={onShowAll} />
    </HStack>
  );
}
