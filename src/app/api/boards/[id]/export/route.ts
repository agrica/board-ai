import { toCsv, toMarkdown } from '@/lib/board/export';
import { exportCss } from '@/lib/board/export-css';
import { toHtml } from '@/lib/board/export-html';
import { Id } from '@/lib/board/schema';
import { BoardError, getBoard } from '@/lib/board/store';
import { BOARD_URL } from '@/lib/board/url';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const error = (status: number, message: string) => Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });

const headers = (type: string, name: string) => ({
  'Content-Type': type,
  'Content-Disposition': 'attachment; filename="' + name + '"',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
});

/**
 * GET ?format=md|csv|html[&card=<id>] → the board as Markdown or as one self-contained HTML page
 * (one card with card=), or one card's records as CSV. Read-only and loopback-only like every
 * route (proxy.ts); errors are JSON { error }.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!Id.safeParse(id).success) return error(400, 'Invalid board id');
  const query = new URL(request.url).searchParams;
  const format = query.get('format') ?? 'md';
  const card = query.get('card') ?? undefined;
  if (format !== 'md' && format !== 'csv' && format !== 'html') return error(400, 'Unknown format "' + format + '" (md, csv or html)');
  if (card !== undefined && !Id.safeParse(card).success) return error(400, 'Invalid card id');
  let board;
  try {
    board = await getBoard(id);
  } catch (e) {
    if (e instanceof BoardError) return error(409, e.message);
    throw e;
  }
  if (!board) return error(404, 'Board "' + id + '" does not exist');
  const target = card === undefined ? undefined : board.cards.find((c) => c.id === card);
  if (card !== undefined && !target) return error(404, 'Card "' + card + '" is not on board "' + id + '"');
  if (format === 'csv') {
    if (!target) return error(400, 'CSV exports one card: add card=<id>');
    const csv = toCsv(target);
    if (csv === null) return error(400, 'Card "' + target.id + '" (' + target.content.type + ') has no rows to export as CSV');
    // The BOM lets Excel read the file as UTF-8 (accents) instead of the system code page.
    return new Response('\uFEFF' + csv, { headers: headers('text/csv; charset=utf-8', id + '-' + target.id + '.csv') });
  }
  if (format === 'html') {
    const html = toHtml(board, { css: exportCss(), url: BOARD_URL + '/b/' + id, ...(target && { cards: [target.id] }) });
    return new Response(html, { headers: headers('text/html; charset=utf-8', id + (target ? '-' + target.id : '') + '.html') });
  }
  const markdown = toMarkdown(board, { url: BOARD_URL + '/b/' + id, ...(target && { cards: [target.id] }) });
  return new Response(markdown, { headers: headers('text/markdown; charset=utf-8', id + (target ? '-' + target.id : '') + '.md') });
}
