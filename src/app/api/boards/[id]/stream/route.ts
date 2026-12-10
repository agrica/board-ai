import { Id, type BoardT } from '@/lib/board/schema';
import { getBoard, subscribe, type BoardPatch } from '@/lib/board/store';
import { sseResponse } from '@/lib/sse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Events: "board" carries a full snapshot (or null), "patch" a BoardPatch the page applies on top
 * of the version it holds. A patch is only worth it when it is smaller than the board itself.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!Id.safeParse(id).success) return new Response('Invalid board id', { status: 400 });
  return sseResponse(request, async (send) => {
    const push = (board: BoardT | null, patch?: BoardPatch) => {
      if (board && patch && JSON.stringify(patch).length < JSON.stringify(board).length) send('patch', patch);
      else send('board', board);
    };
    // Subscribe before reading: a change landing during the read is then sent after the snapshot
    // instead of being lost. Events are held until the snapshot is out so the order stays right;
    // only the latest held board is sent, as a snapshot, since a held patch may predate the read.
    let held: (BoardT | null)[] | null = [];
    const unsubscribe = subscribe(id, (board, patch) => {
      if (held) held.push(board);
      else push(board, patch);
    });
    try {
      send('board', await getBoard(id));
    } catch (error) {
      send('failure', { message: (error as Error).message });
    }
    const pending = held;
    held = null;
    if (pending.length) send('board', pending.at(-1) ?? null);
    return unsubscribe;
  });
}
