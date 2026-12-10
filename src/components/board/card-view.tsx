'use client';

import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { List, ListItem } from '@astryxdesign/core/List';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Table } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { Token } from '@astryxdesign/core/Token';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import dynamic from 'next/dynamic';
import { createContext, memo, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { sameCardContent } from '@/lib/board/equal';
import type { CardContentT, CardT, StatusT } from '@/lib/board/schema';
import { useFormatters, useMessages } from '@/lib/i18n/react';
import { type Ack, AckControl, findAck } from './ack';
import { chartSummary, DOWNSAMPLE_THRESHOLD } from './chart-data';
import { hasSeriesToggles, SeriesToggles, useSeriesVisibility } from './chart-series';
import { MAX_TIMER_MS, staleAt } from './filter';
import { KanbanBody } from './kanban';
import { cardAnchor, detailHref, resolveOptionalHref } from './links';
import { LogBody } from './log';
import { MarkdownText } from './markdown-text';
import { PromptBody } from './prompt';
import { QuizBody } from './quiz';
import { RelativeTime } from './relative-time';
import { ShowAll, useShowAll } from './show-all';
import { formatDuration, HEIGHT, isIsoDate, SCROLL_HEIGHT, SERIES_COLORS, STATUS_DOT, TONE_DOT } from './status';
import { TimelineAxis } from './timeline-axis';
import { TreeBody } from './tree';

/*
 * recharts, KaTeX and the figure renderer are the heaviest client code on the page and many boards use none of them:
 * each is its own chunk, fetched when a card first needs it. No "loading" option, so they suspend to the sized
 * skeleton of the Suspense boundary around them (next/dynamic only adds its own boundary when given one).
 */
const ChartView = dynamic(() => import('./chart').then((m) => m.ChartView));
const Sparkline = dynamic(() => import('./chart').then((m) => m.Sparkline));
const GaugeBody = dynamic(() => import('./gauge').then((m) => m.GaugeBody));
const FigureView = dynamic(() => import('./figure').then((m) => m.FigureView));
const MathBody = dynamic(() => import('./math').then((m) => m.MathBody));

type Size = keyof typeof HEIGHT;
type Of<T extends CardContentT['type']> = Extract<CardContentT, { type: T }>;

function StatusLabel({ status, isPulsing }: { status: StatusT; isPulsing?: boolean }) {
  const label = useMessages().card.status[status];
  return (
    <HStack gap={1.5} align="center">
      <StatusDot variant={STATUS_DOT[status]} label={label} isPulsing={isPulsing} />
      <Text type="supporting">{label}</Text>
    </HStack>
  );
}

function When({ value }: { value: string }) {
  return isIsoDate(value) ? <Timestamp value={value} format="auto" /> : <Text type="supporting" color="secondary">{value}</Text>;
}

/** Cards without an explicit span take a third of the default 12-column board. */
export const DEFAULT_SPAN = 4;

/** How far outside the viewport a heavy body starts loading, so it is usually drawn before it scrolls in. */
const NEAR_MARGIN = 400;

/**
 * True once the element is on screen or close to it, then for good. A board of 50 charts draws only what is
 * visible at first; printing draws everything. Without IntersectionObserver (old browsers, tests) it is true at once.
 */
export function useNearScreen(ref: RefObject<HTMLElement | null>): boolean {
  const [isNear, setIsNear] = useState(false);
  useLayoutEffect(() => {
    if (isNear) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setIsNear(true);
      return;
    }
    const box = el.getBoundingClientRect();
    if (box.top < window.innerHeight + NEAR_MARGIN && box.bottom > -NEAR_MARGIN) {
      setIsNear(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setIsNear(true);
    }, { rootMargin: `${NEAR_MARGIN}px` });
    observer.observe(el);
    const onPrint = () => setIsNear(true);
    window.addEventListener('beforeprint', onPrint);
    return () => {
      observer.disconnect();
      window.removeEventListener('beforeprint', onPrint);
    };
  }, [isNear, ref]);
  return isNear;
}

/** A heavy body: a skeleton of its final height until it is near the screen and its code has loaded. */
function Deferred({ height, children }: { height: number; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const isNear = useNearScreen(ref);
  const skeleton = <Skeleton height={height} />;
  return (
    <VStack ref={ref} minHeight={height}>
      {isNear ? <Suspense fallback={skeleton}>{children}</Suspense> : skeleton}
    </VStack>
  );
}

/**
 * Desktop widget (one card filling its window): the card body takes the height left under the title, and the bodies
 * that can grow (charts, figures, gauges) draw at that height instead of their size's fixed one.
 */
const FillContext = createContext(false);

/** A flex child that takes the height its parent has left, and no more (min-height 0 lets it shrink below its content). */
const FILL: CSSProperties = { flex: '1 1 0', minHeight: 0 };

/**
 * The element's own height, followed as it changes. Only used on boxes sized by their parent (FILL with overflow
 * hidden), never by their content: what is drawn at that height cannot change it, so there is no resize loop.
 */
export function useOwnHeight(ref: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const measure = () => setHeight(Math.floor(box.clientHeight));
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    measure();
    return () => observer.disconnect();
  }, [ref]);
  return height;
}

/** Gives its children the height its parent leaves it; draws nothing until that height is known. */
function FillBox({ children }: { children: (height: number) => ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const height = useOwnHeight(ref);
  return (
    <VStack ref={ref} style={{ ...FILL, overflow: 'hidden' }} data-fill-box="">
      {height > 0 ? <Suspense fallback={<Skeleton height={height} />}>{children(height)}</Suspense> : null}
    </VStack>
  );
}

/**
 * Astryx tables bleed to the edges of the Card around them (negative margins read from the
 * --container-padding-* variables). Inside this scroll box the bleed overflows it instead and
 * draws a useless horizontal scrollbar on every table: the box resets the variables, so the
 * table fits its width and only scrolls sideways when its columns really do not fit.
 */
const NO_BLEED = {
  '--container-padding-inline-start': '0px',
  '--container-padding-inline-end': '0px',
  '--_container-bleed-block-start': '0px',
  '--_container-bleed-block-end': '0px',
} as CSSProperties;

/**
 * A scrollable box must be reachable by keyboard to be scrolled without a mouse,
 * and once focusable it needs a name so screen readers announce what it holds.
 */
function Scroll({ size, label, children }: { size: Size; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const max = SCROLL_HEIGHT[size];
  const fits = useFitsWithin(ref, max + SCROLL_SLACK);
  // In a widget the card body itself scrolls, within the window: no second, shorter scroll box inside it.
  const isFill = useContext(FillContext);
  return (
    <VStack ref={ref} isScrollable style={{ ...NO_BLEED, maxHeight: fits || isFill ? undefined : max }} tabIndex={0} role="region" aria-label={label}>
      {children}
    </VStack>
  );
}

/**
 * Content that passes the scroll height by less than about one row: the box grows to show it instead. A scrollbar
 * that hides a few pixels (or half a line) only makes the reader scroll for nothing.
 */
export const SCROLL_SLACK = 64;

/** True once the box's content is measured no taller than `limit`; follows the content as it changes. */
function useFitsWithin(ref: RefObject<HTMLDivElement | null>, limit: number) {
  const [fits, setFits] = useState(false);
  useEffect(() => {
    const box = ref.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    // scrollHeight is the content's full height, clipped or not, so one measure works in both states.
    const measure = () => setFits(box.scrollHeight <= limit);
    const observer = new ResizeObserver(measure);
    const observeChildren = () => {
      observer.disconnect();
      observer.observe(box);
      for (const child of box.children) observer.observe(child);
    };
    observeChildren();
    // Rows added or removed by a live patch change the children themselves.
    const mutations = new MutationObserver(() => {
      observeChildren();
      measure();
    });
    mutations.observe(box, { childList: true });
    measure();
    return () => {
      observer.disconnect();
      mutations.disconnect();
    };
  }, [ref, limit]);
  return fits;
}

/** Height of the KPI trend line, also its skeleton's. */
const SPARKLINE_HEIGHT = 44;

function KpiBody({ content }: { content: Of<'kpi'> }) {
  const { value, unit, caption, delta, status, sparkline } = content;
  const f = useFormatters();
  const sentiment = delta?.sentiment ?? (delta?.direction === 'up' ? 'positive' : delta?.direction === 'down' ? 'negative' : 'neutral');
  const arrow = delta?.direction === 'up' ? '▲' : delta?.direction === 'down' ? '▼' : '●';
  const trendColor =
    status === 'error' ? 'var(--color-text-error)' : status === 'warning' ? 'var(--color-text-warning)' : SERIES_COLORS[0]!;
  return (
    <VStack gap={2}>
      <HStack gap={1.5} align="end" wrap="wrap">
        <Text type="display-2" weight="semibold" hasTabularNumbers>
          {typeof value === 'number' ? f.number.format(value) : value}
        </Text>
        {unit ? <Text type="large" color="secondary">{unit}</Text> : null}
      </HStack>
      {delta || status ? (
        <HStack gap={2} align="center" wrap="wrap">
          {delta ? (
            <Token size="sm" label={`${arrow} ${delta.value}`} color={sentiment === 'positive' ? 'green' : sentiment === 'negative' ? 'red' : 'gray'} />
          ) : null}
          {status ? <StatusLabel status={status} /> : null}
        </HStack>
      ) : null}
      {caption ? <Text type="supporting" color="secondary">{caption}</Text> : null}
      {sparkline && sparkline.length > 1 ? (
        <Deferred height={SPARKLINE_HEIGHT}>
          <Sparkline values={sparkline} color={trendColor} />
        </Deferred>
      ) : null}
    </VStack>
  );
}

function TableBody({ content, size, label }: { content: Of<'table'>; size: Size; label: string }) {
  type Row = Record<string, string | number | boolean | null> & { __row: number };
  const f = useFormatters();
  // A table is often a ranking or sorted by severity: its first rows matter most, unlike a log's.
  const { shown, offset, hidden, showAll } = useShowAll(content.rows, { from: 'start' });
  const rows: Row[] = shown.map((row, index) => ({ ...row, __row: offset + index }));
  const columns = content.columns.map((col) => ({
    key: col.key,
    header: col.header,
    align: col.align,
    renderCell: (row: Row) => {
      const v = row[col.key];
      if (v === null || v === undefined || v === '') return <Text color="secondary">—</Text>;
      switch (col.format) {
        case 'number':
          return <Text hasTabularNumbers>{typeof v === 'number' ? f.number.format(v) : String(v)}</Text>;
        case 'percent':
          return <Text hasTabularNumbers>{typeof v === 'number' ? f.percent.format(v) : String(v)}</Text>;
        case 'date':
          return <When value={String(v)} />;
        case 'status':
          return String(v) in STATUS_DOT ? <StatusLabel status={String(v) as StatusT} /> : <Text>{String(v)}</Text>;
        default:
          return <Text>{String(v)}</Text>;
      }
    },
  }));
  return (
    <VStack gap={2}>
      <Scroll size={size} label={label}>
        <Table data={rows} columns={columns} idKey={(row) => row.__row} density={content.density ?? 'compact'} hasHover />
      </Scroll>
      <ShowAll hidden={hidden} onShowAll={showAll} />
    </VStack>
  );
}

function ListBody({ content, size, label }: { content: Of<'list'>; size: Size; label: string }) {
  return (
    <Scroll size={size} label={label}>
      <List hasDividers density="compact" edge="flush" listStyle={content.ordered ? 'decimal' : 'none'}>
        {content.items.map((item, i) => (
          <ListItem
            key={i}
            label={item.label}
            description={item.description}
            href={resolveOptionalHref(item.href)}
            endContent={
              item.status || item.meta ? (
                <HStack gap={3} align="center">
                  {item.meta ? <Text type="supporting" color="secondary">{item.meta}</Text> : null}
                  {item.status ? <StatusLabel status={item.status} /> : null}
                </HStack>
              ) : undefined
            }
          />
        ))}
      </List>
    </Scroll>
  );
}

/** Context every body may need beyond its content: where to post, what was acknowledged, whether this is a wall. */
type BodyContext = { board?: string; acks?: readonly Ack[]; onAck?: (item?: string) => void | Promise<boolean>; isWall: boolean };

/** Items worth acknowledging: an OK or informative line needs no "I have seen it". */
const ACKABLE = new Set<StatusT>(['error', 'warning']);

function StatusBody({ card, content, size, label, ctx }: { card: string; content: Of<'status'>; size: Size; label: string; ctx: BodyContext }) {
  return (
    <Scroll size={size} label={label}>
      <List hasDividers density="compact" edge="flush">
        {content.items.map((item, i) => (
          <ListItem
            key={i}
            label={item.label}
            description={item.detail}
            endContent={
              <HStack gap={3} align="center">
                {item.updatedAt ? <RelativeTime value={item.updatedAt} isCompact /> : null}
                <StatusLabel status={item.status} isPulsing={item.status === 'error' && !findAck(ctx.acks, card, item.label)} />
                {ACKABLE.has(item.status) ? (
                  <AckControl ack={findAck(ctx.acks, card, item.label)} onAck={ctx.onAck ? () => ctx.onAck!(item.label) : undefined} isWall={ctx.isWall} what={item.label} />
                ) : null}
              </HStack>
            }
          />
        ))}
      </List>
    </Scroll>
  );
}

function ProgressBody({ content }: { content: Of<'progress'> }) {
  return (
    <VStack gap={3}>
      {content.items.map((item, i) => (
        <ProgressBar
          key={i}
          label={item.label}
          value={item.value}
          max={item.max ?? 100}
          hasValueLabel
          formatValueLabel={item.valueLabel ? () => item.valueLabel! : undefined}
          variant={item.status ? STATUS_DOT[item.status] : 'accent'}
        />
      ))}
    </VStack>
  );
}

function MetadataBody({ content }: { content: Of<'metadata'> }) {
  return (
    <MetadataList columns={content.columns && content.columns > 1 ? content.columns : 'single'}>
      {content.items.map((item, i) => (
        <MetadataListItem key={i} label={item.label}>
          <Text>{item.value}</Text>
        </MetadataListItem>
      ))}
    </MetadataList>
  );
}

function TimelineBody({ content, size, label }: { content: Of<'timeline'>; size: Size; label: string }) {
  if (content.scale === 'time') return <TimelineAxis content={content} size={size} label={label} />;
  return (
    <Scroll size={size} label={label}>
      <List hasDividers density="compact" edge="flush">
        {content.events.map((event, i) => (
          <ListItem
            key={i}
            label={event.label}
            description={event.description}
            align="first-line"
            endContent={
              <HStack gap={3} align="center">
                <When value={event.time} />
                {event.status ? <StatusLabel status={event.status} /> : null}
              </HStack>
            }
          />
        ))}
      </List>
    </Scroll>
  );
}

function ChartBody({ content, size, isWall }: { content: Of<'chart'>; size: Size; isWall: boolean }) {
  // The toggles need no recharts: drawn here at once, the deferred placeholder only stands for the plot, whose
  // height it knows, so nothing below moves when the chart loads.
  const { hidden, toggle } = useSeriesVisibility(content.series);
  const t = useMessages().chart;
  const f = useFormatters();
  const isThinned = (content.kind === 'line' || content.kind === 'area') && content.data.length > DOWNSAMPLE_THRESHOLD;
  const isFill = useContext(FillContext);
  if (isFill) {
    return (
      <VStack gap={2} style={FILL}>
        <VisuallyHidden>{chartSummary(content, t, f)}</VisuallyHidden>
        {hasSeriesToggles(content, isWall) ? <SeriesToggles series={content.series} hidden={hidden} onToggle={toggle} /> : null}
        <FillBox>{(height) => <ChartView content={content} height={height} isWall={isWall} hidden={hidden} />}</FillBox>
      </VStack>
    );
  }
  return (
    <VStack gap={0}>
      {/* The drawing says little to a screen reader: its figures are spelled out, from the full data. */}
      <VisuallyHidden>{chartSummary(content, t, f)}</VisuallyHidden>
      <VStack gap={2}>
      {hasSeriesToggles(content, isWall) ? <SeriesToggles series={content.series} hidden={hidden} onToggle={toggle} /> : null}
      <Deferred height={HEIGHT[size]}>
        <ChartView content={content} height={HEIGHT[size]} isWall={isWall} hidden={hidden} />
      </Deferred>
      {isThinned ? (
        <Text type="supporting" color="secondary">
          {isWall
            ? t.thinnedWall(f.number.format(content.data.length))
            : t.thinned(f.number.format(content.data.length))}
        </Text>
      ) : null}
      </VStack>
    </VStack>
  );
}

function AlertBody({ card, content, ctx }: { card: string; content: Of<'alert'>; ctx: BodyContext }) {
  const ack = findAck(ctx.acks, card);
  return (
    <VStack gap={2}>
      <Banner status={content.status} title={content.message} description={content.description} collapsible={false} />
      <HStack justify="end">
        <AckControl ack={ack} onAck={ctx.onAck ? () => ctx.onAck!() : undefined} isWall={ctx.isWall} what={content.message} />
      </HStack>
    </VStack>
  );
}

/** Rough heights of the formula and gauge bodies, so their skeletons do not make the card jump when they load. */
const MATH_HEIGHT = 64;

/** A gauge in a widget: the room its value and label take under the arc, and the smallest arc worth drawing. */
const GAUGE_TEXT_HEIGHT = 96;
const GAUGE_MIN_ARC = 48;

function CardBody({ card, ctx }: { card: CardT; ctx: BodyContext }) {
  const size: Size = card.size ?? 'md';
  const isFill = useContext(FillContext);
  const label = card.title;
  const content = card.content;
  switch (content.type) {
    case 'kpi':
      return <KpiBody content={content} />;
    case 'table':
      return <TableBody content={content} size={size} label={label} />;
    case 'list':
      return <ListBody content={content} size={size} label={label} />;
    case 'status':
      return <StatusBody card={card.id} content={content} size={size} label={label} ctx={ctx} />;
    case 'progress':
      return <ProgressBody content={content} />;
    case 'chart':
      return <ChartBody content={content} size={size} isWall={ctx.isWall} />;
    case 'metadata':
      return <MetadataBody content={content} />;
    case 'timeline':
      return <TimelineBody content={content} size={size} label={label} />;
    case 'markdown':
      return (
        <Scroll size={size} label={label}>
          <MarkdownText>{content.markdown}</MarkdownText>
        </Scroll>
      );
    case 'code':
      return (
        <CodeBlock
          code={content.code}
          language={content.language ?? 'plaintext'}
          title={content.filename}
          width="100%"
          maxHeight={SCROLL_HEIGHT[size]}
          size="sm"
          isDiff={content.diff}
          hasLineNumbers={content.lineNumbers}
          startLineNumber={content.startLine}
          highlightLines={content.highlightLines}
        />
      );
    case 'alert':
      return <AlertBody card={card.id} content={content} ctx={ctx} />;
    case 'math':
      return (
        <Deferred height={MATH_HEIGHT}>
          <MathBody latex={content.latex} caption={content.caption} />
        </Deferred>
      );
    case 'gauge':
      if (isFill) return <FillBox>{(height) => <GaugeBody content={content} maxHeight={Math.max(GAUGE_MIN_ARC, height - GAUGE_TEXT_HEIGHT)} />}</FillBox>;
      return (
        <Deferred height={HEIGHT.sm}>
          <GaugeBody content={content} />
        </Deferred>
      );
    case 'log':
      return <LogBody content={content} size={size} label={label} card={card.id} acks={ctx.acks} onAck={ctx.onAck} isWall={ctx.isWall} />;
    case 'kanban':
      return <KanbanBody content={content} size={size} label={label} />;
    case 'figure':
      if (isFill) return <FillBox>{(height) => <FigureView content={content} size={size} label={label} maxHeight={height} />}</FillBox>;
      return (
        <Deferred height={HEIGHT[size]}>
          <FigureView content={content} size={size} label={label} />
        </Deferred>
      );
    case 'prompt':
      return <PromptBody content={content} card={card.id} board={ctx.board} isWall={ctx.isWall} />;
    case 'quiz':
      return <QuizBody content={content} />;
    case 'tree':
      return <TreeBody content={content} size={size} label={label} />;
    default: {
      // Fails to compile when the schema gains a card type this switch does not render.
      const unreachable: never = content;
      return unreachable;
    }
  }
}

export type CardViewProps = {
  card: CardT;
  /** Id of the board shown: needed to post a prompt's answer and to give the drill-down link a way back. */
  board?: string;
  /** The board's acknowledgements (all cards or this card's: only this card's are read). Keep the array stable. */
  acks?: readonly Ack[];
  /** Records an acknowledgement of the card (no item) or of one of its items. Keep the function stable. */
  /** Resolves false when the acknowledgement was not recorded, so the control can say so. */
  onAck?: (item?: string) => void | Promise<boolean>;
  /** Wall mode: a display, so no range slider, series toggles, ack buttons or forms. */
  isWall?: boolean;
  /** Desktop widget: the card fills its container's height and its body (chart, figure, gauge) takes what is left. */
  isFill?: boolean;
  /**
   * Whether the card carries its id="card-<id>" anchor (default true). A board that puts the anchor on the grid cell
   * around the card, so a link reaches a card hidden in a tab group, passes false to avoid a duplicate id.
   */
  hasAnchor?: boolean;
};

/**
 * Seconds the card has been stale, or null while it is fresh. Read after mount only: the server's clock and the
 * first client render would disagree, and one timer per card wakes it exactly when it turns stale, then each minute.
 */
export function useStaleFor(updatedAt: string, staleAfter: number | undefined): number | null {
  const [now, setNow] = useState<number | null>(null);
  const at = staleAt({ updatedAt, staleAfter });
  useEffect(() => {
    if (at === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      timer = setTimeout(tick, t > at ? 60_000 : Math.min(at - t + 50, MAX_TIMER_MS));
    };
    timer = setTimeout(tick, 0);
    return () => clearTimeout(timer);
  }, [at]);
  if (at === undefined || now === null || now <= at) return null;
  return (now - at) / 1000;
}

/** How long a card stays marked as just updated. */
export const HIGHLIGHT_MS = 4000;

/**
 * True for a few seconds after the card's updatedAt changes; never on the first render. The store keeps updatedAt
 * when a card is resent unchanged, so a new stamp is a real change, with one exception: a card with staleAfter is
 * re-stamped on every resend to confirm it is current, and only for those is the content compared.
 */
export function useJustUpdated(card: CardT): boolean {
  const [seen, setSeen] = useState(card);
  // The updatedAt being highlighted: a new change restarts the countdown because the effect sees a new value.
  const [highlighted, setHighlighted] = useState<string | null>(null);
  if (seen.updatedAt !== card.updatedAt) {
    setSeen(card);
    if (card.staleAfter === undefined || !sameCardContent(seen, card)) setHighlighted(card.updatedAt);
  }
  useEffect(() => {
    if (highlighted === null) return;
    const timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlighted]);
  return highlighted !== null;
}

/** True while the page URL points at this card (#card-<id>), as after following a link or a drill-down to it. */
export function useIsTarget(anchor: string): boolean {
  const [isTarget, setIsTarget] = useState(false);
  useEffect(() => {
    const check = () => setIsTarget(decodeURIComponent(window.location.hash.slice(1)) === anchor);
    check();
    window.addEventListener('hashchange', check);
    window.addEventListener('popstate', check);
    return () => {
      window.removeEventListener('hashchange', check);
      window.removeEventListener('popstate', check);
    };
  }, [anchor]);
  return isTarget;
}

function CardViewImpl({ card, board, acks, onAck, isWall = false, hasAnchor = true, isFill = false }: CardViewProps) {
  const staleFor = useStaleFor(card.updatedAt, card.staleAfter);
  const isJustUpdated = useJustUpdated(card);
  const anchor = cardAnchor(card.id);
  const isTarget = useIsTarget(anchor);
  const t = useMessages().card;
  // Stale data is at least a warning, but an error the card already reports stays an error.
  const declared = card.tone && card.tone !== 'neutral' ? card.tone : null;
  const tone = staleFor !== null && declared !== 'error' ? 'warning' : declared;
  const stale = staleFor === null ? null : t.staleFor(formatDuration(staleFor, t.duration));
  const footer = [stale ?? (tone ? t.tone[tone] : null), card.source, card.owner ? t.owner(card.owner) : null].filter(Boolean).join(' · ');
  const ctx: BodyContext = { board, acks, onAck, isWall };
  return (
    <Card
      id={hasAnchor ? anchor : undefined}
      padding={4}
      height="100%"
      elevation={isTarget ? 'high' : isJustUpdated ? 'med' : 'none'}
      data-target={isTarget ? '' : undefined}
      // A card reached by its anchor stops below the page edge instead of under it.
      style={{ scrollMarginTop: 'var(--spacing-8)' }}
    >
      <VStack gap={3} height="100%" justify="between">
        <VStack gap={3} style={isFill ? FILL : undefined}>
          <HStack gap={2} align="start" justify="between">
            <VStack gap={0.5}>
              <HStack gap={2} align="center">
                {tone ? <StatusDot variant={TONE_DOT[tone]} label={t.tone[tone]} tooltip={t.tone[tone]} /> : null}
                <Heading level={3} maxLines={2}>
                  {card.title}
                </Heading>
              </HStack>
              {card.subtitle ? <Text type="supporting" color="secondary">{card.subtitle}</Text> : null}
            </VStack>
            {card.detail ? (
              <Link href={detailHref(card.detail, board)} type="supporting" maxLines={1}>
                {t.details}
              </Link>
            ) : null}
          </HStack>
          {isFill ? (
            // The body scrolls inside the card when it is taller than the window (a long table); a chart never is.
            <VStack isScrollable style={FILL} tabIndex={0} role="region" aria-label={card.title}>
              <FillContext value>
                <CardBody card={card} ctx={ctx} />
              </FillContext>
            </VStack>
          ) : (
            <CardBody card={card} ctx={ctx} />
          )}
        </VStack>
        <HStack gap={2} align="center" justify="between">
          {/* The tone dot alone would carry its meaning by color only: its label is repeated here as text. */}
          {footer ? (
            <Text type="supporting" color="secondary" maxLines={1}>
              {footer}
            </Text>
          ) : null}
          <HStack gap={1.5} align="center">
            {/* The dot pulses only where motion is allowed: StatusDot honors prefers-reduced-motion itself. */}
            {isJustUpdated ? <StatusDot variant="accent" label={t.updated} tooltip={t.updated} isPulsing /> : null}
            <RelativeTime value={card.updatedAt} isCompact />
          </HStack>
        </HStack>
      </VStack>
    </Card>
  );
}

/**
 * The store stamps a new updatedAt on every write to a card, so id + updatedAt identify its content:
 * a board push then re-renders only the cards that changed, not every chart on the page.
 */
function sameCard(prev: CardViewProps, next: CardViewProps): boolean {
  const { card: a, ...restA } = prev;
  const { card: b, ...restB } = next;
  if (a.id !== b.id || a.updatedAt !== b.updatedAt) return false;
  const keys = Object.keys(restA) as (keyof typeof restA)[];
  return keys.length === Object.keys(restB).length && keys.every((k) => restA[k] === restB[k]);
}

export const CardView = memo(CardViewImpl, sameCard);
