import { Id } from '@/lib/board/schema';
import { getBoard, subscribe } from '@/lib/board/store';
import { sseResponse } from '@/lib/sse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!Id.safeParse(id).success) return new Response('Invalid board id', { status: 400 });
  return sseResponse(request, async (send) => {
    try {
      send('board', await getBoard(id));
    } catch (error) {
      send('failure', { message: (error as Error).message });
    }
    return subscribe(id, (board) => send('board', board));
  });
}
