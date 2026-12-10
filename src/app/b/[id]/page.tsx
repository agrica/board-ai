import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BoardView, type BoardViewParams } from '@/components/board/board-view';
import { Id } from '@/lib/board/schema';
import { getBoard } from '@/lib/board/store';

export const dynamic = 'force-dynamic';

type SearchParams = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ id: string }>; searchParams: Promise<SearchParams> };

const KEYS = ['wall', 'cycle', 'every', 'only', 'q'] as const;

/** Keeps the parameters the view understands, first value only, so a repeated key cannot crash it. */
function viewParams(search: SearchParams): BoardViewParams {
  const out: BoardViewParams = {};
  for (const key of KEYS) {
    const value = search[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) out[key] = first;
  }
  return out;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const board = Id.safeParse(id).success ? await getBoard(id).catch(() => null) : null;
  return { title: `${board?.title ?? id} · Board AI` };
}

export default async function BoardPage({ params, searchParams }: Props) {
  const { id } = await params;
  if (!Id.safeParse(id).success) notFound();
  let initial = null;
  let failure: string | null = null;
  try {
    initial = await getBoard(id);
  } catch (error) {
    failure = (error as Error).message;
  }
  // Keyed by id: a wall rotation navigates between boards on this same page, and each board
  // needs its own stream and state rather than the previous board's.
  return <BoardView key={id} id={id} initial={initial} initialFailure={failure} params={viewParams(await searchParams)} />;
}
