import { Id } from '@/lib/board/schema';
import { getBoard, subscribe } from '@/lib/board/store';
import { sseResponse } from '@/lib/sse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!Id.safeParse(id).success) return new Response('Invalid board id', { status: 400 });
  return sseResponse(request, async (send) => {
    // Subscribe before reading: a change landing during the read is then sent after the snapshot
    // instead of being lost. Events are held until the snapshot is out so the order stays right.
    let held: { board: Parameters<Parameters<typeof subscribe>[1]>[0] }[] | null = [];
    const unsubscribe = subscribe(id, (board) => {
      if (held) held.push({ board });
      else send('board', board);
    });
    try {
      send('board', await getBoard(id));
    } catch (error) {
      send('failure', { message: (error as Error).message });
    }
    const pending = held;
    held = null;
    const latest = pending.at(-1);
    if (latest) send('board', latest.board);
    return unsubscribe;
  });
}
