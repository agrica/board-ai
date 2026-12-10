'use client';

import { AppShell } from '@astryxdesign/core/AppShell';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid, GridSpan } from '@astryxdesign/core/Grid';
import { useHotkeys, useMediaQuery } from '@astryxdesign/core/hooks';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { TopNav, TopNavHeading } from '@astryxdesign/core/TopNav';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BoardT, CardT } from '@/lib/board/schema';
import { CardView, DEFAULT_SPAN } from './card-view';
import { type Filter, isFiltering, isProblem, matches, MAX_TIMER_MS, readFilter, staleAt, writeFilter } from './filter';
import { LiveIndicator } from './live';
import { useBoardStream } from './use-board-stream';
import { useTabTitle } from './use-tab-title';
import { readCycle, useCycle, useFullscreen, useIdleCursor, useWakeLock } from './use-wall';

/** Below this width a 12-column grid leaves cards too narrow for their charts and tables. */
const MEDIUM_COLUMNS = 6;

/**
 * Spans are written for the board's own column count: scale them to the grid actually shown so
 * cards keep their relative widths, rounding up so a small card never collapses to nothing.
 */
export function scaledSpan(span: number, boardColumns: number, cols: number): number {
  return Math.min(cols, Math.ceil((span * cols) / boardColumns));
}

type Width = 'wide' | 'medium' | 'narrow';

function CardGrid({ cards, columns, width }: { cards: CardT[]; columns: number; width: Width }) {
  const cols = width === 'narrow' ? 1 : width === 'medium' ? Math.min(MEDIUM_COLUMNS, columns) : columns;
  return (
    <Grid columns={cols} gap={4} align="stretch">
      {cards.map((card) => (
        <GridSpan key={card.id} columns={scaledSpan(card.span ?? DEFAULT_SPAN, columns, cols)}>
          <CardView card={card} />
        </GridSpan>
      ))}
    </Grid>
  );
}

const EXAMPLE = `Demandez par exemple à Claude :
  « Affiche sur le board l'état de ce dépôt git »
  « Fais un board de santé du projet (tests, types, lint) »`;

const EMPTY: CardT[] = [];

/** Query parameters the page passes through: wall mode, rotation and filters. */
export type BoardViewParams = { wall?: string; cycle?: string; every?: string; only?: string; q?: string };

/**
 * The time staleness is judged against, for the problem count and the "Problèmes" filter. Undefined until mounted,
 * since the server's clock and the first client render would disagree; then it moves only when a card turns
 * stale (or the cards change), so the board does not re-render on a fixed tick.
 */
export function useStaleClock(cards: CardT[]): number | undefined {
  const [now, setNow] = useState<number>();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      const next = Math.min(...cards.map(staleAt).filter((at): at is number => at !== undefined && at >= t));
      if (Number.isFinite(next)) timer = setTimeout(tick, Math.min(next - t + 50, MAX_TIMER_MS));
    };
    tick();
    return () => clearTimeout(timer);
  }, [cards]);
  return now;
}

const hiddenLabel = (n: number) => (n > 1 ? `${n} cartes masquées` : `${n} carte masquée`);

export function BoardView({
  id,
  initial,
  initialFailure,
  params = {},
}: {
  id: string;
  initial: BoardT | null;
  initialFailure: string | null;
  params?: BoardViewParams;
}) {
  const isWall = params.wall === '1';
  const { board, failure, live } = useBoardStream(id, initial, initialFailure, isWall);
  const [filter, setFilter] = useState<Filter>(() => readFilter(params));
  const search = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const narrow = useMediaQuery('(max-width: 900px)');
  const medium = useMediaQuery('(max-width: 1200px)');
  const width: Width = narrow ? 'narrow' : medium ? 'medium' : 'wide';

  const cycle = useMemo(() => readCycle(params.cycle, params.every), [params.cycle, params.every]);
  const navigate = useCallback((href: string) => router.replace(href), [router]);
  useCycle(isWall ? cycle : null, id, navigate);
  const fullscreen = useFullscreen();
  useWakeLock(isWall);
  useIdleCursor(isWall);

  const updateFilter = (next: Filter) => {
    setFilter(next);
    // Kept in the URL so a filtered view can be bookmarked or opened on a wall screen; replaceState
    // updates the address without a server round trip.
    window.history.replaceState(null, '', `${window.location.pathname}${writeFilter(window.location.search, next)}`);
  };

  useHotkeys([
    { keys: '/', onPress: () => search.current?.focus(), isDisabled: isWall },
    { keys: 'f', onPress: fullscreen.toggle, isDisabled: !isWall },
  ]);

  const allCards = board?.cards ?? EMPTY;
  const now = useStaleClock(allCards);
  const problems = useMemo(() => allCards.filter((card) => isProblem(card, now)).length, [allCards, now]);
  // The version, not the board object: a reconnect resends the same board as a new object, which is no change to see.
  useTabTitle(board?.title ?? id, problems, board?.version);

  const filtering = isFiltering(filter);
  const shown = useMemo(() => (filtering ? allCards.filter((card) => matches(card, filter, now)) : allCards), [allCards, filter, filtering, now]);
  const hidden = allCards.length - shown.length;

  const columns = board?.columns ?? 12;
  // One pass over the cards per board push, instead of one filter per section on every render.
  const { loose, bySection } = useMemo(() => {
    const sectioned = new Map<string, CardT[]>();
    const unsectioned: CardT[] = [];
    for (const card of shown) {
      if (!card.section) unsectioned.push(card);
      else sectioned.set(card.section, [...(sectioned.get(card.section) ?? []), card]);
    }
    return { loose: unsectioned, bySection: sectioned };
  }, [shown]);

  // A board that exists but cannot be read is not missing: the empty state would wrongly invite creating it.
  const isEmpty = board ? board.cards.length === 0 && board.sections.length === 0 : !failure;
  const title = board?.title ?? id;
  const stamp = board ? <Timestamp value={board.updatedAt} format="relative" isLive /> : null;

  const topNav = isWall ? undefined : (
    <TopNav
      heading={<TopNavHeading heading={title} headingHref={`/b/${id}`} superheading="Board AI" superheadingHref="/" />}
      endContent={
        <HStack gap={4} align="center">
          {stamp}
          <LiveIndicator live={live} />
        </HStack>
      }
    />
  );

  const header = isWall ? (
    <HStack gap={4} align="center" justify="between" wrap="wrap">
      <Heading level={1} maxLines={1}>
        {title}
      </Heading>
      <HStack gap={4} align="center">
        {stamp}
        <LiveIndicator live={live} />
        <Button
          label={fullscreen.isFullscreen ? 'Quitter le plein écran' : 'Plein écran'}
          variant="ghost"
          size="sm"
          tooltip="Touche F"
          onClick={fullscreen.toggle}
        />
      </HStack>
    </HStack>
  ) : (
    <VStack gap={1}>
      <Heading level={1}>{title}</Heading>
      {board?.subtitle ? (
        <Text type="large" color="secondary">
          {board.subtitle}
        </Text>
      ) : null}
    </VStack>
  );

  const toolbar =
    !isWall && allCards.length > 0 ? (
      <HStack gap={4} align="center" wrap="wrap">
        <SegmentedControl label="Cartes affichées" value={filter.only} onChange={(only) => updateFilter({ ...filter, only: only === 'issues' ? 'issues' : 'all' })}>
          <SegmentedControlItem value="all" label="Tous" />
          <SegmentedControlItem value="issues" label={problems > 0 ? `Problèmes (${problems})` : 'Problèmes'} />
        </SegmentedControl>
        <TextInput
          ref={search}
          type="search"
          label="Rechercher dans les cartes"
          isLabelHidden
          placeholder="Rechercher (touche /)"
          startIcon="search"
          hasClear
          value={filter.q}
          onChange={(q) => updateFilter({ ...filter, q })}
        />
        {hidden > 0 ? (
          <Text type="supporting" color="secondary">
            {hiddenLabel(hidden)}
          </Text>
        ) : null}
      </HStack>
    ) : null;

  return (
    <AppShell topNav={topNav} height="auto" variant="surface">
      <VStack gap={isWall ? 4 : 8} padding={isWall ? 4 : 6}>
        {header}
        {toolbar}
        {failure ? (
          <Banner status="error" title="Board illisible" description={failure} collapsible={false}>
            <Text type="supporting">Corrigez le fichier JSON du board, ou demandez à Claude de restaurer une version enregistrée (board_restore) ou de supprimer le board (board_delete).</Text>
          </Banner>
        ) : null}

        {isEmpty ? (
          <VStack gap={4} align="center">
            <EmptyState
              headingLevel={2}
              title={board ? 'Ce board est vide' : `Le board « ${id} » n'existe pas encore`}
              description="Il se remplit en direct quand Claude utilise l'outil MCP board_apply."
            />
            <CodeBlock code={EXAMPLE} hasCopyButton={false} hasLanguageLabel={false} />
          </VStack>
        ) : null}

        {filtering && allCards.length > 0 && shown.length === 0 ? (
          <Text color="secondary">{isWall ? hiddenLabel(hidden) : 'Aucune carte ne correspond au filtre.'}</Text>
        ) : null}

        {loose.length > 0 ? <CardGrid cards={loose} columns={columns} width={width} /> : null}

        {board?.sections.map((section) => {
          const cards = bySection.get(section.id) ?? EMPTY;
          // A filter that leaves a section empty hides it: its heading alone would only add noise.
          if (filtering && cards.length === 0) return null;
          return (
            <VStack key={section.id} gap={4}>
              <VStack gap={1}>
                <Heading level={2}>{section.title}</Heading>
                {section.description ? <Text color="secondary">{section.description}</Text> : null}
              </VStack>
              {cards.length > 0 ? (
                <CardGrid cards={cards} columns={columns} width={width} />
              ) : (
                <Text type="supporting" color="secondary">
                  Aucune carte pour l'instant.
                </Text>
              )}
            </VStack>
          );
        })}
      </VStack>
    </AppShell>
  );
}
