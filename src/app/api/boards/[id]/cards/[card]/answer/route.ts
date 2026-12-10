import * as z from 'zod';
import { Id } from '@/lib/board/schema';
import { AnswerError, answerPrompt, BoardError } from '@/lib/board/store';
import { issues } from '@/lib/zod-issues';
import { readAction, textResponse } from '../../../../../action-guard';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ values: z.record(z.string(), z.unknown()) });

/**
 * POST { values } → 200 with the updated card. The user answered a prompt card: the answer is checked
 * against its fields and written through the store (history reason "user"), so board_await_answer
 * and open pages see it like any change. 409 when the card is not an open prompt.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; card: string }> }) {
  const { id, card } = await params;
  const read = await readAction(request);
  if ('response' in read) return read.response;
  if (!Id.safeParse(id).success || !Id.safeParse(card).success) return textResponse(400, 'Invalid board or card id');
  const parsed = Body.safeParse(read.body);
  if (!parsed.success) return textResponse(400, 'Invalid answer: ' + issues(parsed.error));
  try {
    const updated = await answerPrompt(id, card, parsed.data.values);
    return Response.json(updated, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof AnswerError) return textResponse(error.status, error.message);
    // Any other store refusal (a board file broken by hand) is a conflict with the board's state.
    if (error instanceof BoardError) return textResponse(409, error.message);
    throw error;
  }
}
