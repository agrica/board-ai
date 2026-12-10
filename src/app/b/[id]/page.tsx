import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BoardView, type BoardViewParams } from '@/components/board/board-view';
import { readTabs } from '@/components/board/groups';
import { Id } from '@/lib/board/schema';
import { getBoard } from '@/lib/board/store';
import { resolveLocale } from '@/lib/i18n/locale';
import { LocaleProvider } from '@/lib/i18n/react';

export const dynamic = 'force-dynamic';

type SearchParams = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ id: string }>; searchParams: Promise<SearchParams> };

const KEYS = ['wall', 'desktop', 'cycle', 'every', 'only', 'q', 'from', 'present', 'step', 'embed', 'cards', 'section', 'bg', 'alpha'] as const;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Keeps the parameters the view understands, first value only, so a repeated key cannot crash it. */
function viewParams(search: SearchParams): BoardViewParams {
  const out: BoardViewParams = {};
  for (const key of KEYS) {
    const value = first(search[key]);
    if (value !== undefined) out[key] = value;
  }
  // Open tabs come as ?tab.<group>=<card>, one key per group: not a fixed list.
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    const v = first(value);
    if (v !== undefined) query.append(key, v);
  }
  const tabs = readTabs(query);
  if (Object.keys(tabs).length > 0) out.tabs = tabs;
  return out;
}

/** The title of the board a drill-down link came from, for the "← parent" breadcrumb; unreadable means no title. */
async function parentTitle(from: string | undefined, id: string): Promise<string | undefined> {
  if (!from || from === id || !Id.safeParse(from).success) return undefined;
  const parent = await getBoard(from).catch(() => null);
  return parent?.title;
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
  const search = await searchParams;
  const view = viewParams(search);
  // French by default, like the card bodies; ?lang= is the explicit opt-in to another interface language.
  const locale = resolveLocale({ lang: search.lang });
  // Keyed by id: a wall rotation navigates between boards on this same page, and each board
  // needs its own stream and state rather than the previous board's.
  return (
    <LocaleProvider locale={locale}>
      <BoardView key={id} id={id} initial={initial} initialFailure={failure} params={view} parentTitle={await parentTitle(view.from, id)} />
    </LocaleProvider>
  );
}
