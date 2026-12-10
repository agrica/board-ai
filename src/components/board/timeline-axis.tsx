'use client';

import { VStack } from '@astryxdesign/core/Layout';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { z } from 'zod';
import type { TimelineContent } from '@/lib/board/schema';
import { isoTime } from '@/lib/board/schema-plain';
import { type Formatters, formatters } from '@/lib/i18n/format';
import { type Messages, messagesFor } from '@/lib/i18n/messages';
import { useFormatters, useMessages } from '@/lib/i18n/react';
import { SCROLL_HEIGHT, SERIES_COLORS, STATUS_COLOR } from './status';

type Timeline = z.infer<typeof TimelineContent>;
type Event = Timeline['events'][number];

/**
 * The SVG draws in CSS pixels at the card's measured width (one user unit per pixel), so text keeps its size in a
 * narrow card instead of shrinking with a fixed viewBox. WIDTH is the width before it is measured (server render).
 */
const WIDTH = 600;
const MIN_WIDTH = 280;
const ROW = 22;
const AXIS = 22;
const PAD = 8;
const LANE_LABEL = 96;
/** The supporting text size, in pixels. */
const FONT = 12;
/** An estimate of one character's advance at FONT, enough to keep labels apart without measuring text. */
const CHAR = FONT * 0.6;
/** Event labels are cut past this many characters (the full label is in the tooltip and the list). */
const LABEL_MAX = 40;
/** Gap between a mark and its label. */
const LABEL_GAP = 4;
/** Milestones are diamonds; this is their half-width, also the room they claim when rows are packed. */
const MARK = 5;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const STEPS = [MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 91 * DAY, 365 * DAY];

/** A round tick step giving about `target` intervals over the range. */
export function timeStep(range: number, target = 6): number {
  return STEPS.find((s) => range / s <= target) ?? STEPS.at(-1)!;
}

/** A label cut to `max` characters, with an ellipsis so the cut shows. */
export function clipLabel(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}

/** The estimated drawn width of an event label, in user units. */
export const labelWidth = (label: string) => clipLabel(label, LABEL_MAX).length * CHAR;

/** Room the "now" label takes right of its line. */
const nowWidth = (text: string) => text.length * CHAR + 3;

export type Placed = { event: Event; start: number; end: number | null; lane: number; row: number };

/**
 * Lanes in order of first appearance, and in each lane rows packed greedily so overlapping events never cover
 * each other. Events without a valid ISO start (which the schema rejects) are left out.
 */
export function layoutEvents(events: readonly Event[], msPerUnit: number): { lanes: string[]; rows: number[]; placed: Placed[] } {
  const lanes: string[] = [];
  const placed: Placed[] = [];
  const ends: number[][] = [];
  const timed = events
    .map((event) => ({ event, start: isoTime(event.start ?? event.time), end: event.end ? isoTime(event.end) : null }))
    .filter((e): e is { event: Event; start: number; end: number | null } => e.start !== null)
    .toSorted((a, b) => a.start - b.start);
  for (const { event, start, end } of timed) {
    // The label runs past its mark: its estimated width is claimed too, so it is not drawn over the next event.
    const room = (MARK + LABEL_GAP + labelWidth(event.label)) * msPerUnit;
    const name = event.lane ?? '';
    let lane = lanes.indexOf(name);
    if (lane === -1) {
      lane = lanes.push(name) - 1;
      ends.push([]);
    }
    const rows = ends[lane]!;
    let row = rows.findIndex((free) => free <= start);
    if (row === -1) row = rows.push(0) - 1;
    rows[row] = Math.max(end ?? start, start + room);
    placed.push({ event, start, end, lane, row });
  }
  return { lanes, rows: ends.map((r) => r.length), placed };
}

const noSubscribe = () => () => {};
/**
 * False while the server renders and while the client hydrates, true afterwards (and at once in a
 * client-only render). Tick labels and event dates are formatted in the viewer's time zone, which the
 * server does not know: drawing them only on the client avoids a hydration mismatch (React #418).
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(noSubscribe, () => true, () => false);
}

/** Now, read after mount (the server's clock would not match the first client render) and every 30 s. */
export function useNow(intervalMs = 30_000): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(Date.now());
      timer = setTimeout(tick, intervalMs);
    };
    timer = setTimeout(tick, 0);
    return () => clearTimeout(timer);
  }, [intervalMs]);
  return now;
}

const colorOf = (e: Event) => (e.status ? STATUS_COLOR[e.status] : SERIES_COLORS[0]!);

/** One event as a sentence: the tooltip and the screen-reader list, in the page language (French by default). */
export const describeEvent = (p: Placed, t: Messages['card'] = messagesFor('fr').card, f: Formatters = formatters('fr')) =>
  [p.event.label, p.end !== null ? t.timelineSpan(f.full.format(p.start), f.full.format(p.end)) : f.full.format(p.start), p.event.lane, p.event.status ? t.status[p.event.status] : null, p.event.description]
    .filter(Boolean)
    .join(' · ');

/** The element's width in CSS pixels, followed as the card resizes; `fallback` until measured. */
function useWidth<T extends HTMLElement>(fallback: number) {
  // A callback ref: the element appears only once the timeline has events to draw.
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    if (!el || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(([entry]) => {
      const measured = Math.round(entry?.contentRect.width ?? 0);
      if (measured > 0) setWidth(measured);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

export function TimelineAxis({ content, size, label }: { content: Timeline; size: keyof typeof SCROLL_HEIGHT; label: string }) {
  const now = useNow();
  const hydrated = useHydrated();
  const m = useMessages().card;
  const f = useFormatters();
  const [box, measured] = useWidth<HTMLElement>(WIDTH);
  const width = Math.max(MIN_WIDTH, measured);
  const stamps = content.events.flatMap((e) => [isoTime(e.start ?? e.time), e.end ? isoTime(e.end) : null]).filter((t): t is number => t !== null);
  if (stamps.length === 0) return null;
  let lo = Math.min(...stamps);
  let hi = Math.max(...stamps);
  if (hi === lo) {
    lo -= HOUR;
    hi += HOUR;
  }
  const margin = (hi - lo) * 0.03;
  lo -= margin;
  hi += margin;
  const hasLanes = content.events.some((e) => e.lane);
  const left = PAD + (hasLanes ? LANE_LABEL : 0);
  const inner = width - left - PAD;
  const msPerUnit = (hi - lo) / inner;
  const X = (t: number) => left + (t - lo) / msPerUnit;
  const { lanes, rows, placed } = layoutEvents(content.events, msPerUnit);
  const laneTop: number[] = [];
  let y = PAD;
  for (const count of rows) {
    laneTop.push(y);
    y += count * ROW + PAD;
  }
  const height = y + AXIS;
  // Same height before hydration, so the card does not jump when the drawing appears.
  if (!hydrated) return <VStack ref={box} style={{ height, maxHeight: SCROLL_HEIGHT[size] }} />;
  const step = timeStep(hi - lo);
  const ticks: number[] = [];
  // Day steps and longer start at local midnight, so ticks fall on dates rather than on arbitrary hours.
  const first = step >= DAY ? new Date(new Date(lo).setHours(0, 0, 0, 0)).getTime() + DAY : Math.ceil(lo / step) * step;
  for (let t = first; t <= hi && ticks.length < 40; t += step) ticks.push(t);
  const tickLabel = (at: number) => (step >= DAY ? f.shortDay.format(at) : f.time.format(at));
  const NOW_WIDTH = nowWidth(m.timelineNow);

  return (
    <VStack ref={box} isScrollable style={{ maxHeight: SCROLL_HEIGHT[size] }}>
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" role="img" aria-label={m.timelineLabel(label, placed.length)} style={{ display: 'block' }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={X(t)} x2={X(t)} y1={PAD} y2={height - AXIS} stroke="var(--color-border)" strokeWidth={0.5} />
            <text x={X(t)} y={height - AXIS + FONT + 4} textAnchor="middle" fill="var(--color-text-secondary)" fontSize={FONT}>
              {tickLabel(t)}
            </text>
          </g>
        ))}
        {hasLanes
          ? lanes.map((lane, i) => (
              <text key={`lane${i}`} x={PAD} y={laneTop[i]! + ROW / 2} dominantBaseline="middle" fill="var(--color-text-secondary)" fontSize={FONT}>
                <title>{lane || m.timelineOther}</title>
                {clipLabel(lane || m.timelineOther, Math.floor((LANE_LABEL - LABEL_GAP) / CHAR))}
              </text>
            ))
          : null}
        {placed.map((p, i) => {
          const cy = laneTop[p.lane]! + p.row * ROW + ROW / 2;
          const color = colorOf(p.event);
          const x0 = X(p.start);
          const isBar = p.end !== null && p.end > p.start;
          const x1 = isBar ? Math.max(X(p.end!), x0 + 2) : x0;
          const text = clipLabel(p.event.label, LABEL_MAX);
          // A label that would run past the right edge (clipped by the SVG) is drawn left of its mark instead.
          const after = isBar ? x0 + LABEL_GAP : x0 + MARK + LABEL_GAP;
          const isFlipped = after + labelWidth(p.event.label) > width - PAD && (!isBar || x1 - x0 < labelWidth(p.event.label) + 2 * LABEL_GAP);
          return (
            <g key={i} data-event={isBar ? 'bar' : 'milestone'}>
              <title>{describeEvent(p, m, f)}</title>
              {isBar ? (
                <rect x={x0} y={cy - ROW / 2 + 3} width={x1 - x0} height={ROW - 6} rx={3} fill={color} fillOpacity={0.35} stroke={color} strokeWidth={1} />
              ) : (
                <polygon points={`${x0},${cy - MARK} ${x0 + MARK},${cy} ${x0},${cy + MARK} ${x0 - MARK},${cy}`} fill={color} />
              )}
              <text
                x={isFlipped ? (isBar ? x0 - LABEL_GAP : x0 - MARK - LABEL_GAP) : after}
                y={cy}
                textAnchor={isFlipped ? 'end' : 'start'}
                dominantBaseline="middle"
                fill="var(--color-text-primary)"
                fontSize={FONT}
              >
                {text}
              </text>
            </g>
          );
        })}
        {now !== null && now >= lo && now <= hi ? (
          <g data-now="">
            <line x1={X(now)} x2={X(now)} y1={PAD / 2} y2={height - AXIS} stroke="var(--color-text-error)" strokeWidth={1.5} />
            <text
              x={X(now)}
              y={PAD / 2 + FONT / 2}
              dx={X(now) + NOW_WIDTH > width - PAD ? -3 : 3}
              textAnchor={X(now) + NOW_WIDTH > width - PAD ? 'end' : 'start'}
              fill="var(--color-text-error)"
              fontSize={FONT}
            >
              {m.timelineNow}
            </text>
          </g>
        ) : null}
      </svg>
      {/* The drawing is one image to assistive technology; the events are listed for it in order. */}
      <VisuallyHidden as="ul">
        {placed.map((p, i) => (
          <li key={i}>{describeEvent(p, m, f)}</li>
        ))}
      </VisuallyHidden>
    </VStack>
  );
}
