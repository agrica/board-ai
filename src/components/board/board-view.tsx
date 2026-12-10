'use client';

import { AppShell } from '@astryxdesign/core/AppShell';
import { BreadcrumbItem, Breadcrumbs } from '@astryxdesign/core/Breadcrumbs';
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
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BoardT, CardT, SectionT } from '@/lib/board/schema';
import { ID_PATTERN } from '@/lib/board/schema-plain';
import { formatSince as formatSinceIn } from '@/lib/i18n/format';
import type { Locale } from '@/lib/i18n/messages';
import { useLocale, useMessages } from '@/lib/i18n/react';
import { BoardContext, type BoardContextValue, CardSlot, CardTabs } from './card-tabs';
import { DEFAULT_SPAN } from './card-view';
import { ExportMenu } from './export-menu';
import { InstallButton } from './install-button';
import { ThemeMenu } from './theme-mode';
import { type Filter, isFiltering, isProblem, matches, MAX_TIMER_MS, readFilter, staleAt, writeFilter } from './filter';
import { blockSpan, groupOf, toBlocks } from './groups';
import { LiveIndicator } from './live';
import { useBoardStream } from './use-board-stream';
import { useAcks } from './use-feedback';
import { useHashTarget, useScrollToTarget } from './use-hash-target';
import { useDesktopNotifications } from './use-notify';
import { presentSlides, readPresent, usePresentation } from './use-present';
import { useTabs, useTick, WALL_TAB_MS } from './use-tabs';
import { useTabTitle } from './use-tab-title';
import { readCycle, readDesktopAlpha, readDesktopBackground, useCycle, useDesktopBackground, useDesktopMode, useFullscreen, useIdleCursor, useWakeLock } from './use-wall';

/** A flex child that takes the height its parent has left, and no more (min-height 0 lets it shrink below its content). */
const FILL = { flex: '1 1 0', minHeight: 0 } as const;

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

// Memoized: a live patch keeps the other cards' objects (see applyPatch) and each section's array (see
// useSectionedCards), so only the grid holding a changed card re-renders.
const CardGrid = memo(function CardGrid({ cards, columns, width, flatten = false }: { cards: CardT[]; columns: number; width: Width; flatten?: boolean }) {
  const cols = width === 'narrow' ? 1 : width === 'medium' ? Math.min(MEDIUM_COLUMNS, columns) : columns;
  const blocks = useMemo(() => toBlocks(cards, flatten), [cards, flatten]);
  return (
    <Grid columns={cols} gap={4} align="stretch">
      {blocks.map((block) =>
        block.kind === 'card' ? (
          <GridSpan key={block.card.id} id={`card-${block.card.id}`} columns={scaledSpan(blockSpan(block, DEFAULT_SPAN), columns, cols)}>
            <CardSlot card={block.card} hasAnchor={false} />
          </GridSpan>
        ) : (
          // data-cards lets a #card-<id> link find a card that sits in a tab (see cardElement).
          <GridSpan key={`group:${block.id}`} data-cards={block.cards.map((card) => card.id).join(' ')} columns={scaledSpan(blockSpan(block, DEFAULT_SPAN), columns, cols)}>
            <CardTabs group={block.id} cards={block.cards} />
          </GridSpan>
        ),
      )}
    </Grid>
  );
});

/** One board section: memoized, so a patch to another section's cards skips it entirely. */
const Section = memo(function Section({
  section,
  cards,
  columns,
  width,
  isEmbed,
  emptyLabel,
}: {
  section: SectionT;
  cards: CardT[];
  columns: number;
  width: Width;
  isEmbed: boolean;
  emptyLabel: string;
}) {
  return (
    <VStack gap={isEmbed ? 2 : 4}>
      <VStack gap={1}>
        <Heading level={2}>{section.title}</Heading>
        {section.description && !isEmbed ? <Text color="secondary">{section.description}</Text> : null}
      </VStack>
      {cards.length > 0 ? (
        <CardGrid cards={cards} columns={columns} width={width} />
      ) : (
        <Text type="supporting" color="secondary">
          {emptyLabel}
        </Text>
      )}
    </VStack>
  );
});

const EMPTY: CardT[] = [];

const sameList = (a: CardT[], b: CardT[]) => a.length === b.length && a.every((card, i) => card === b[i]);

/**
 * The last card list built for each first card. A list holding the very same card objects as before (applyPatch
 * keeps unchanged cards) is answered with the earlier array, so memoized sections and grids skip rendering. Lists
 * of the same immutable cards are interchangeable, so sharing this cache between boards is harmless.
 */
const listCache = new WeakMap<CardT, CardT[]>();

function stableList(list: CardT[]): CardT[] {
  const first = list[0];
  if (!first) return EMPTY;
  const known = listCache.get(first);
  if (known && sameList(known, list)) return known;
  listCache.set(first, list);
  return list;
}

/** Splits the shown cards into loose ones and one list per section, in a single pass, keeping unchanged lists. */
export function useSectionedCards(shown: CardT[]): { loose: CardT[]; bySection: Map<string, CardT[]> } {
  return useMemo(() => {
    const sectioned = new Map<string, CardT[]>();
    const unsectioned: CardT[] = [];
    for (const card of shown) {
      if (!card.section) unsectioned.push(card);
      else {
        const list = sectioned.get(card.section);
        if (list) list.push(card);
        else sectioned.set(card.section, [card]);
      }
    }
    for (const [section, list] of sectioned) sectioned.set(section, stableList(list));
    return { loose: stableList(unsectioned), bySection: sectioned };
  }, [shown]);
}

/**
 * Query parameters the page passes through: wall mode, rotation, filters, the board this one was opened from,
 * presentation (present, step), embedding (embed, cards, section), desktop wallpaper (desktop) and the open tab of
 * each group.
 */
export type BoardViewParams = {
  wall?: string;
  desktop?: string;
  cycle?: string;
  every?: string;
  only?: string;
  q?: string;
  from?: string;
  present?: string;
  step?: string;
  embed?: string;
  cards?: string;
  section?: string;
  /** Desktop widget background (translucent, transparent) and card surface opacity (0..100): one card in desktop mode only. */
  bg?: string;
  alpha?: string;
  tabs?: Record<string, string>;
};

/**
 * The time staleness is judged against, for the problem count and the "Problèmes" filter. Undefined until mounted,
 * since the server's clock and the first client render would disagree; then it moves only when a card turns
 * stale (or the cards change), so the board does not re-render on a fixed tick.
 */
export function useStaleClock(cards: CardT[]): number | undefined {
  const [now, setNow] = useState<number>();
  // The time last published: a push that turns no card stale keeps it, so the board renders once per push, not twice
  // (a new time would also change the board context and re-render every card).
  const published = useRef<number | undefined>(undefined);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const t = Date.now();
      const last = published.current;
      // Staleness reads "now > staleAt": judging against t instead of last changes nothing unless some staleAt
      // falls in [last, t). (Timers fire only once a card turns stale, so a timer tick always publishes.)
      if (last === undefined || cards.some((card) => {
        const at = staleAt(card);
        return at !== undefined && at >= last && at < t;
      })) {
        published.current = t;
        setNow(t);
      }
      const next = Math.min(...cards.map(staleAt).filter((at): at is number => at !== undefined && at >= t));
      if (Number.isFinite(next)) timer = setTimeout(tick, Math.min(next - t + 50, MAX_TIMER_MS));
    };
    tick();
    return () => clearTimeout(timer);
  }, [cards]);
  return now;
}

/** True once `isActive` has held for `ms`: a reconnect within that time is not worth an "offline" banner. */
export function useAfter(isActive: boolean, ms: number): boolean {
  const [isDue, setIsDue] = useState(false);
  useEffect(() => {
    if (!isActive) return;
    const timer = setTimeout(() => setIsDue(true), ms);
    return () => {
      clearTimeout(timer);
      setIsDue(false);
    };
  }, [isActive, ms]);
  return isActive && isDue;
}

/** How long the stream may be down before the page says it shows an old copy. */
export const OFFLINE_BANNER_MS = 5_000;

/** "14:05" for today, "09/12 14:05" before: the day matters once the outage spans midnight. */
export function formatSince(iso: string, now = new Date(), locale: Locale = 'fr'): string {
  return formatSinceIn(iso, now, locale);
}

/** ?cards=a,b keeps those cards only; ids that cannot be cards are ignored, and none left means no restriction. */
export function readCardList(value: string | undefined): Set<string> | null {
  const ids = (value ?? '').split(',').map((s) => s.trim()).filter((s) => ID_PATTERN.test(s));
  return ids.length > 0 ? new Set(ids) : null;
}

export function BoardView({
  id,
  initial,
  initialFailure,
  params = {},
  parentTitle,
}: {
  id: string;
  initial: BoardT | null;
  initialFailure: string | null;
  params?: BoardViewParams;
  /** Title of the board named by ?from=, read by the page; the id is shown when it cannot be read. */
  parentTitle?: string;
}) {
  const { board: t, app } = useMessages();
  const locale = useLocale();
  const hiddenLabel = t.hidden;
  const isPresent = params.present === '1';
  const isWall = params.wall === '1' && !isPresent;
  // A desktop wallpaper (Lively Wallpaper and the like): read-only and calm, it lets the screen sleep, keeps the
  // user's pointer, and drops its stream while hidden (a fullscreen app pauses the wallpaper).
  const isDesktop = params.desktop === '1' && !isPresent && !isWall;
  const isEmbed = params.embed === '1' && !isPresent && !isWall && !isDesktop;
  // Screens nobody interacts with: they keep retrying forever, stay awake and hide the pointer.
  const isUnattended = isWall || isPresent;
  // Nothing to answer or toggle there: acknowledgements, prompts and chart controls stay read-only.
  const isPassive = isUnattended || isDesktop;
  const { board, failure, live, acks: serverAcks, offlineSince } = useBoardStream(id, initial, initialFailure, isPassive, isDesktop);
  const [filter, setFilter] = useState<Filter>(() => readFilter(params));
  const search = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const narrow = useMediaQuery('(max-width: 900px)');
  const medium = useMediaQuery('(max-width: 1200px)');
  const width: Width = narrow || isEmbed ? 'narrow' : medium ? 'medium' : 'wide';

  const cycle = useMemo(() => readCycle(params.cycle, params.every), [params.cycle, params.every]);
  const navigate = useCallback((href: string) => router.replace(href), [router]);
  useCycle(isWall ? cycle : null, id, navigate);
  const fullscreen = useFullscreen();
  useWakeLock(isUnattended);
  useIdleCursor(isUnattended);
  useDesktopMode(isDesktop);

  const { tabs, select: selectTab } = useTabs(params.tabs);
  const rotation = useTick(isWall, WALL_TAB_MS);
  const { acksFor, handlerFor } = useAcks(id, serverAcks);
  // A wallpaper never notifies (nor focuses its window on a click): the board's own tab does that.
  const notify = useDesktopNotifications(id, isDesktop ? null : board, navigate);

  const updateFilter = (next: Filter) => {
    setFilter(next);
    // Kept in the URL so a filtered view can be bookmarked or opened on a wall screen; replaceState
    // updates the address without a server round trip.
    const { pathname, search: query, hash } = window.location;
    window.history.replaceState(null, '', `${pathname}${writeFilter(query, next)}${hash}`);
  };

  useHotkeys([
    { keys: '/', onPress: () => search.current?.focus(), isDisabled: isPassive || isEmbed },
    { keys: 'f', onPress: fullscreen.toggle, isDisabled: !isUnattended },
  ]);

  // An embed or a wallpaper shows a chosen part of the board: the listed cards, or one section (one per screen).
  const isScoped = isEmbed || isDesktop;
  const embedCards = useMemo(() => (isScoped ? readCardList(params.cards) : null), [isScoped, params.cards]);
  const embedSection = isScoped && params.section && ID_PATTERN.test(params.section) ? params.section : undefined;
  // A desktop widget: one card per window (the desktop app's widgets), shown alone and filling the window.
  const isWidget = isDesktop && embedCards?.size === 1;
  useDesktopBackground(isWidget ? readDesktopBackground(params.bg) : undefined, isWidget ? readDesktopAlpha(params.alpha) : undefined);
  const boardCards = board?.cards ?? EMPTY;
  const allCards = useMemo(
    () => (embedCards || embedSection ? boardCards.filter((card) => (!embedCards || embedCards.has(card.id)) && (!embedSection || card.section === embedSection)) : boardCards),
    [boardCards, embedCards, embedSection],
  );
  const now = useStaleClock(allCards);
  const problems = useMemo(() => allCards.filter((card) => isProblem(card, now)).length, [allCards, now]);
  // The version, not the board object: a reconnect resends the same board as a new object, which is no change to see.
  useTabTitle(board?.title ?? id, problems, board?.version);

  // Search and "Problèmes" judge every card, tabs included: a group keeps the tabs that match and hides when none does.
  const filtering = isFiltering(filter);
  const shown = useMemo(() => (filtering ? allCards.filter((card) => matches(card, filter, now)) : allCards), [allCards, filter, filtering, now]);
  const hidden = allCards.length - shown.length;

  const target = useHashTarget();
  // A link to a card inside a group opens its tab first, so there is something to scroll to.
  const targetGroup = target ? groupOf(board, target) : undefined;
  useEffect(() => {
    if (target && targetGroup) selectTab(targetGroup, target);
  }, [target, targetGroup, selectTab]);
  useScrollToTarget(target, board);

  const present = readPresent(board);
  const slides = useMemo(() => presentSlides(board, allCards), [board, allCards]);
  const presentation = usePresentation({ slides, isActive: isPresent, initialStep: params.step, present });

  const columns = board?.columns ?? 12;
  // One pass over the cards per board push, instead of one filter per section on every render.
  const { loose, bySection } = useSectionedCards(shown);

  const isOffline = useAfter((live === 'offline' || live === 'closed') && offlineSince !== undefined, OFFLINE_BANNER_MS);

  const context = useMemo<BoardContextValue>(
    () => ({ board: id, isWall: isPassive, isOffline, now, tabs, selectTab, rotation, acksFor, handlerFor }),
    [id, isPassive, isOffline, now, tabs, selectTab, rotation, acksFor, handlerFor],
  );

  // A board that exists but cannot be read is not missing: the empty state would wrongly invite creating it.
  const isEmpty = board ? board.cards.length === 0 && board.sections.length === 0 : !failure;
  const title = board?.title ?? id;
  const stamp = board ? <Timestamp value={board.updatedAt} format="relative" isLive /> : null;
  const from = params.from && ID_PATTERN.test(params.from) && params.from !== id ? params.from : undefined;

  const offlineBanner =
    isOffline && offlineSince ? (
      <Banner
        status="warning"
        title={t.offlineSince(formatSince(offlineSince, undefined, locale))}
        description={t.offlineDescription}
        collapsible={false}
      />
    ) : null;

  const failureBanner = failure ? (
    <Banner status="error" title={t.unreadable} description={failure} collapsible={false}>
      <Text type="supporting">{t.unreadableHelp}</Text>
    </Banner>
  ) : null;

  const fullscreenButton = (
    <Button label={fullscreen.isFullscreen ? t.exitFullscreen : t.fullscreen} variant="ghost" size="sm" tooltip={t.fullscreenKey} onClick={fullscreen.toggle} />
  );

  if (isPresent) {
    const slide = presentation.slide;
    return (
      <BoardContext value={context}>
        <AppShell height="auto" variant="surface">
          <VStack gap={6} padding={6}>
            <HStack gap={4} align="center" justify="between" wrap="wrap">
              <Text type="large" color="secondary" maxLines={1}>
                {title}
              </Text>
              <HStack gap={2} align="center">
                {presentation.canFollow ? <Button label={t.follow} variant="secondary" size="sm" tooltip={t.followTooltip} onClick={presentation.follow} /> : null}
                <Button label={t.previous} variant="ghost" size="sm" tooltip={t.previousKey} isDisabled={presentation.index === 0} onClick={presentation.previous} />
                <Text type="supporting" aria-live="polite">
                  {presentation.count > 0 ? `${presentation.index + 1} / ${presentation.count}` : '0 / 0'}
                </Text>
                <Button label={t.next} variant="ghost" size="sm" tooltip={t.nextKey} isDisabled={presentation.index >= presentation.count - 1} onClick={presentation.next} />
                {fullscreenButton}
                <Button label={t.exitPresentation} variant="ghost" size="sm" href={`/b/${id}`} />
              </HStack>
            </HStack>
            {offlineBanner}
            {failureBanner}
            {slide ? (
              <VStack gap={4}>
                <VStack gap={1}>
                  <Heading level={1}>{slide.title}</Heading>
                  {slide.description ? <Text type="large" color="secondary">{slide.description}</Text> : null}
                </VStack>
                <CardGrid cards={slide.cards} columns={columns} width={width} />
              </VStack>
            ) : (
              <EmptyState headingLevel={1} title={t.nothingToPresent} description={t.noCardYet} />
            )}
          </VStack>
        </AppShell>
      </BoardContext>
    );
  }

  // A desktop widget (one card per window, ?desktop=1&cards=<one id>): the card alone, without the board's title,
  // stamp or section heading, filling the window: the page never scrolls, a chart takes the height left in the card
  // and follows the window as it is resized (the window's size never follows the content, so nothing can loop).
  if (isWidget) {
    const card = shown[0];
    return (
      <BoardContext value={context}>
        <AppShell height="fill" variant="surface">
          <VStack gap={2} padding={2} height="100%">
            {offlineBanner}
            {failureBanner}
            {card ? (
              <VStack style={FILL}>
                <CardSlot card={card} hasAnchor={false} isFill />
              </VStack>
            ) : (
              <EmptyState headingLevel={1} title={board ? t.nothingToPresent : t.missing(id)} />
            )}
          </VStack>
        </AppShell>
      </BoardContext>
    );
  }

  const notifyButton =
    notify.state === 'unsupported' ? null : (
      <Button
        label={t.notify[notify.state]}
        variant="ghost"
        size="sm"
        tooltip={t.notifyTooltip[notify.state]}
        isDisabled={notify.state === 'denied'}
        onClick={() => void notify.toggle()}
      />
    );

  const compact = isWall || isEmbed || isDesktop;
  const topNav =
    compact ? undefined : (
      <TopNav
        heading={<TopNavHeading heading={title} headingHref={`/b/${id}`} superheading={app.name} superheadingHref="/" />}
        endContent={
          <HStack gap={4} align="center">
            {stamp}
            <LiveIndicator live={live} />
            {notifyButton}
            {allCards.length > 0 ? <Button label={t.present} variant="ghost" size="sm" href={`/b/${id}?present=1`} /> : null}
            {allCards.length > 0 ? <ExportMenu board={id} cards={allCards} /> : null}
            <InstallButton />
            <ThemeMenu />
          </HStack>
        }
      />
    );

  const header = compact ? (
    <HStack gap={4} align="center" justify="between" wrap="wrap">
      <Heading level={1} maxLines={1}>
        {title}
      </Heading>
      <HStack gap={4} align="center">
        {isEmbed ? null : stamp}
        <LiveIndicator live={live} />
        {isWall ? fullscreenButton : null}
      </HStack>
    </HStack>
  ) : (
    <VStack gap={1}>
      {from ? (
        <Breadcrumbs label={t.parent}>
          <BreadcrumbItem href={`/b/${from}`} isCurrent={false}>{`← ${parentTitle ?? from}`}</BreadcrumbItem>
        </Breadcrumbs>
      ) : null}
      <Heading level={1}>{title}</Heading>
      {board?.subtitle ? (
        <Text type="large" color="secondary">
          {board.subtitle}
        </Text>
      ) : null}
    </VStack>
  );

  const toolbar =
    !compact && allCards.length > 0 ? (
      <HStack gap={4} align="center" wrap="wrap">
        <SegmentedControl label={t.shownCards} value={filter.only} onChange={(only) => updateFilter({ ...filter, only: only === 'issues' ? 'issues' : 'all' })}>
          <SegmentedControlItem value="all" label={t.all} />
          <SegmentedControlItem value="issues" label={problems > 0 ? t.problemsCount(problems) : t.problems} />
        </SegmentedControl>
        <TextInput
          ref={search}
          type="search"
          label={t.search}
          isLabelHidden
          placeholder={t.searchPlaceholder}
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
    <BoardContext value={context}>
      <AppShell topNav={topNav} height="auto" variant="surface">
        <VStack gap={isEmbed ? 3 : compact ? 4 : 8} padding={isEmbed ? 2 : compact ? 4 : 6}>
          {header}
          {toolbar}
          {offlineBanner}
          {failureBanner}

          {isEmpty ? (
            <VStack gap={4} align="center">
              <EmptyState
                headingLevel={2}
                title={board ? t.empty : t.missing(id)}
                description={t.emptyDescription}
              />
              <CodeBlock code={t.example} hasCopyButton={false} hasLanguageLabel={false} />
            </VStack>
          ) : null}

          {filtering && allCards.length > 0 && shown.length === 0 ? (
            <Text color="secondary">{isWall || isDesktop ? hiddenLabel(hidden) : t.noMatch}</Text>
          ) : null}

          {loose.length > 0 ? <CardGrid cards={loose} columns={columns} width={width} /> : null}

          {board?.sections.map((section) => {
            if (embedSection && section.id !== embedSection) return null;
            const cards = bySection.get(section.id) ?? EMPTY;
            // A filter (or an embed's card list) that leaves a section empty hides it: its heading alone would only add noise.
            if ((filtering || embedCards) && cards.length === 0) return null;
            return <Section key={section.id} section={section} cards={cards} columns={columns} width={width} isEmbed={isEmbed} emptyLabel={t.sectionEmpty} />;
          })}
        </VStack>
      </AppShell>
    </BoardContext>
  );
}
