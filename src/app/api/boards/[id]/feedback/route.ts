import * as z from 'zod';
import { addFeedback } from '@/lib/board/feedback';
import { FeedbackInput, Id } from '@/lib/board/schema';
import { getBoard } from '@/lib/board/store';
import { issues } from '@/lib/zod-issues';
import { readAction, textResponse } from '../../../action-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST { card, item?, kind: "ack" } → 204. The user acknowledged a card (or one item of it). Stored
 * outside the board (no version, no history); open pages get the new list as a "feedback" event.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const read = await readAction(request);
  if ('response' in read) return read.response;
  if (!Id.safeParse(id).success) return textResponse(400, 'Invalid board id');
  const parsed = FeedbackInput.safeParse(read.body);
  if (!parsed.success) return textResponse(400, 'Invalid feedback: ' + issues(parsed.error as z.ZodError));
  let board;
  try {
    board = await getBoard(id);
  } catch (error) {
    return textResponse(409, (error as Error).message);
  }
  if (!board?.cards.some((c) => c.id === parsed.data.card)) return textResponse(404, 'Card "' + parsed.data.card + '" is not on board "' + id + '"');
  addFeedback(id, parsed.data);
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}
