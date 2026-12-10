'use client';

import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { useMemo } from 'react';
import { cardRows } from '@/lib/board/export';
import type { CardT } from '@/lib/board/schema';
import { useMessages } from '@/lib/i18n/react';

/** The export route answers with Content-Disposition: attachment, so the page stays where it is. */
export function exportUrl(board: string, format: 'md' | 'csv' | 'html', card?: string): string {
  return '/api/boards/' + encodeURIComponent(board) + '/export?format=' + format + (card ? '&card=' + encodeURIComponent(card) : '');
}

/**
 * "Exporter" in the top bar: the board as Markdown or as a self-contained HTML page, or one card
 * with records (table, chart, list...) as CSV. A plain navigation downloads the file; next/link
 * would try to fetch the route as a page.
 */
export function ExportMenu({ board, cards, download = (url) => window.location.assign(url) }: { board: string; cards: CardT[]; download?: (url: string) => void }) {
  const t = useMessages().exportMenu;
  const items = useMemo<DropdownMenuOption[]>(() => {
    const csv = cards.filter((card) => cardRows(card) !== null);
    return [
      { id: 'md', label: t.markdown, description: t.markdownHint, onClick: () => download(exportUrl(board, 'md')) },
      { id: 'html', label: t.html, description: t.htmlHint, onClick: () => download(exportUrl(board, 'html')) },
      ...(csv.length
        ? [
            { type: 'divider' as const },
            { type: 'section' as const, id: 'csv', title: t.csv, items: csv.map((card) => ({ id: 'csv-' + card.id, label: card.title, onClick: () => download(exportUrl(board, 'csv', card.id)) })) },
          ]
        : []),
    ];
  }, [board, cards, download, t]);
  return <DropdownMenu button={{ label: t.button, variant: 'ghost', size: 'sm' }} items={items} alignment="end" menuMaxHeight={480} />;
}
