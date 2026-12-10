import { listBoards, subscribeList } from '@/lib/board/store';
import { sseResponse } from '@/lib/sse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return sseResponse(request, async (send) => {
    send('boards', await listBoards());
    let pending: NodeJS.Timeout | undefined;
    const unsubscribe = subscribeList(() => {
      clearTimeout(pending);
      pending = setTimeout(async () => send('boards', await listBoards()), 100);
    });
    return () => {
      clearTimeout(pending);
      unsubscribe();
    };
  });
}
