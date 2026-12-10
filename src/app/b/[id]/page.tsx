import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BoardView } from '@/components/board/board-view';
import { Id } from '@/lib/board/schema';
import { getBoard } from '@/lib/board/store';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const board = Id.safeParse(id).success ? await getBoard(id).catch(() => null) : null;
  return { title: `${board?.title ?? id} · Board AI` };
}

export default async function BoardPage({ params }: Props) {
  const { id } = await params;
  if (!Id.safeParse(id).success) notFound();
  let initial = null;
  let failure: string | null = null;
  try {
    initial = await getBoard(id);
  } catch (error) {
    failure = (error as Error).message;
  }
  return <BoardView id={id} initial={initial} initialFailure={failure} />;
}
