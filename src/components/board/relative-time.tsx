'use client';

import { Timestamp } from '@astryxdesign/core/Timestamp';
import { useSyncExternalStore } from 'react';
import { compactRelativeFormat, notAhead } from '@/lib/i18n/format';
import { useLocale } from '@/lib/i18n/react';

/** Stamps remembered by firstSeen: enough for every stamp a page shows at once. */
const SEEN_LIMIT = 1_000;
const seen = new Map<string, number>();

/**
 * When this page first saw a stamp, in the viewer's clock: the same answer for every render and every component
 * showing that stamp, so the result is stable. The oldest entries go first once SEEN_LIMIT is reached.
 */
export function firstSeen(value: string, now = Date.now): number {
  let at = seen.get(value);
  if (at === undefined) {
    at = now();
    seen.set(value, at);
    if (seen.size > SEEN_LIMIT) seen.delete(seen.keys().next().value!);
  }
  return at;
}

const subscribeToNothing = () => () => {};
const onClient = () => true;
const onServer = () => false;

interface Props {
  value: string;
  /** The narrow form ("13h ago") where the locale words it, else the long one. */
  isCompact?: boolean;
  isLive?: boolean;
}

/**
 * How long ago an instant was ("il y a 13 heures", "13h ago"), kept live, with Astryx Timestamp's full-date
 * hover card and spoken label. Two fixes over a bare Timestamp:
 * - `isCompact` asks for the narrow form only where the locale words it: French narrow is "-13 h" / "+3 min"
 *   (CLDR), read as a negative duration, so French gets the long form instead.
 * - A stamp slightly ahead of the viewer's clock (server and LAN viewer clocks disagree) reads as "now" and
 *   counts up from the moment it was seen, instead of "in 2 min".
 */
export function RelativeTime({ value, isCompact = false, isLive = true }: Props) {
  const locale = useLocale();
  // Server renders and the hydration pass keep the value as written (Timestamp shows a fixed UTC date then), so
  // the markup is the same on both sides; the clamp applies from the first client render on.
  const canReadClock = useSyncExternalStore(subscribeToNothing, onClient, onServer);
  const shown = canReadClock ? notAhead(value, firstSeen(value)) : value;
  return <Timestamp value={shown} format={isCompact ? compactRelativeFormat(locale) : 'relative'} isLive={isLive} />;
}
