import { HomeView } from '@/components/board/home-view';
import { listBoards } from '@/lib/board/store';
import { resolveLocale } from '@/lib/i18n/locale';
import { LocaleProvider } from '@/lib/i18n/react';
import { workspaceNames } from '@/lib/workspaces/pages';

export const dynamic = 'force-dynamic';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function HomePage({ searchParams }: Props) {
  // French by default, like the card bodies; ?lang= is the explicit opt-in to another interface language.
  const locale = resolveLocale({ lang: (await searchParams).lang });
  return (
    <LocaleProvider locale={locale}>
      <HomeView initial={await listBoards()} workspaces={workspaceNames()} />
    </LocaleProvider>
  );
}
