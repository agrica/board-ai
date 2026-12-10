import { Id, type BoardT } from '@/lib/board/schema';
import { listFeedback, subscribeFeedback } from '@/lib/board/feedback';
import { getBoard, subscribe, type BoardPatch } from '@/lib/board/store';
import { sseEvent, sseResponse } from '@/lib/sse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The chunk for one live change. Every subscriber gets the same board and patch objects, and
 * sseEvent memoizes on them, so the choice and the serialization happen once per change.
 */
function liveChunk(board: BoardT | null, patch?: BoardPatch): string {
  if (!board || !patch) return sseEvent('board', board);
  const asPatch = sseEvent('patch', patch);
  const asBoard = sseEvent('board', board);
  // A patch is only worth it when it is smaller than the board itself.
  return asPatch.length < asBoard.length ? asPatch : asBoard;
}

/**
 * Events: "board" carries a full snapshot (or null), "patch" a BoardPatch the page applies on top
 * of the version it holds, "feedback" the full list of the board's acks (after the first snapshot,
 * then after each change).
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!Id.safeParse(id).success) return new Response('Invalid board id', { status: 400 });
  return sseResponse(
    request,
    async (send, sendRaw) => {
      // Subscribe before reading: a change landing during the read is then sent after the snapshot
      // instead of being lost. Events are held until the snapshot is out so the order stays right;
      // only the latest held board is sent, as a snapshot, since a held patch may predate the read.
      let held: (BoardT | null)[] | null = [];
      const unsubscribe = subscribe(id, (board, patch) => {
        if (held) held.push(board);
        else sendRaw(liveChunk(board, patch));
      });
      const unsubscribeFeedback = subscribeFeedback(id, (list) => {
        if (!held) send('feedback', list);
      });
      try {
        send('board', await getBoard(id));
      } catch (error) {
        send('failure', { message: (error as Error).message });
      }
      const pending = held;
      held = null;
      if (pending.length) send('board', pending.at(-1) ?? null);
      try {
        send('feedback', listFeedback(id));
      } catch (error) {
        // Acks are an extra: an unreadable history database must not break the live board.
        console.error('[board] feedback unavailable:', (error as Error).message);
      }
      return () => {
        unsubscribe();
        unsubscribeFeedback();
      };
    },
    { channel: `board:${id}` },
  );
}
