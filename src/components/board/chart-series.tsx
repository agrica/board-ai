'use client';

import { HStack } from '@astryxdesign/core/Layout';
import { ToggleButton } from '@astryxdesign/core/ToggleButton';
import { useState } from 'react';
import type { z } from 'zod';
import { isSingleSeries } from '@/lib/board/chart-shapes';
import type { ChartContent } from '@/lib/board/schema';
import { useMessages } from '@/lib/i18n/react';
import { SERIES_COLORS } from './status';

/**
 * The series toggles of a chart, kept out of chart.tsx (which pulls in recharts and loads late): a card renders them
 * at once above the deferred plot, so the space the plot's placeholder reserves is the space the plot takes.
 */

type Chart = z.infer<typeof ChartContent>;

export const seriesColor = (i: number) => SERIES_COLORS[i % SERIES_COLORS.length]!;

/** A swatch in the series color, so each toggle is matched to its line without relying on the legend. */
function Swatch({ color }: { color: string }) {
  return (
    <svg viewBox="0 0 10 10" width="0.75em" height="0.75em" aria-hidden="true">
      <circle cx={5} cy={5} r={5} fill={color} />
    </svg>
  );
}

/**
 * Which series the user switched off or on, by series key: a live patch that rewrites the data, adds a series or
 * reorders them keeps each choice, and a key the user never touched follows the card's own "hidden".
 */
export function useSeriesVisibility(series: Chart['series']) {
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const hidden = new Set(series.filter((s) => overrides[s.key] ?? s.hidden ?? false).map((s) => s.key));
  const toggle = (key: string) => setOverrides((prev) => ({ ...prev, [key]: !(prev[key] ?? series.find((s) => s.key === key)?.hidden ?? false) }));
  return { hidden, toggle };
}

/** On a wall nobody clicks (a static legend names the series there); a one-value kind or a single series needs no toggles. */
export const hasSeriesToggles = (content: Pick<Chart, 'kind' | 'series'>, isWall: boolean) => !isWall && !isSingleSeries(content.kind) && content.series.length > 1;

export function SeriesToggles({ series, hidden, onToggle }: { series: Chart['series']; hidden: ReadonlySet<string>; onToggle: (key: string) => void }) {
  const t = useMessages().chart;
  return (
    <HStack gap={1} wrap="wrap" role="group" aria-label={t.seriesShown}>
      {series.map((s, i) => (
        <ToggleButton key={s.key} size="sm" label={s.label ?? s.key} icon={<Swatch color={seriesColor(i)} />} isPressed={!hidden.has(s.key)} onPressedChange={() => onToggle(s.key)}>
          {s.label ?? s.key}
        </ToggleButton>
      ))}
    </HStack>
  );
}
