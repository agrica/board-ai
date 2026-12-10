import { listBoards, subscribeList } from '@/lib/board/store';
import { sseResponse } from '@/lib/sse';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return sseResponse(request, async (send) => {
    let pending: NodeJS.Timeout | undefined;
    const refresh = async () => {
      try {
        send('boards', await listBoards());
      } catch (error) {
        console.error('[board] could not list boards:', (error as Error).message);
      }
    };
    // Subscribed before the first read so a change during it still triggers a refresh.
    const unsubscribe = subscribeList(() => {
      clearTimeout(pending);
      // One burst of writes or file events gives one list refresh, not one per event.
      pending = setTimeout(() => void refresh(), 100);
    });
    await refresh();
    return () => {
      clearTimeout(pending);
      unsubscribe();
    };
  }, { channel: 'list' });
}
