import { HomeView } from '@/components/board/home-view';
import { listBoards } from '@/lib/board/store';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  return <HomeView initial={await listBoards()} />;
}
