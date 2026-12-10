'use client';

import { VStack } from '@astryxdesign/core/Layout';
import { useMemo, useState, type ReactNode } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  Brush,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { z } from 'zod';
import type { ChartContent, KpiContent } from '@/lib/board/schema';
import { DOWNSAMPLE_THRESHOLD, downsampleRows, overviewIndices, rangeFromOverview, type RowRange, windowRows } from './chart-data';
import { hasSeriesToggles, seriesColor, SeriesToggles, useSeriesVisibility } from './chart-series';
import { formatCompact, formatNumber, STATUS_COLOR } from './status';

export { useSeriesVisibility };

type Chart = z.infer<typeof ChartContent>;

const axis = { stroke: 'var(--color-border)', tick: { fill: 'var(--color-text-secondary)', fontSize: 12 }, tickLine: false };
const tooltipStyle = {
  backgroundColor: 'var(--color-background-popover)',
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-element)',
  color: 'var(--color-text-primary)',
};

/** Past this many points the x axis is too dense to read without a range slider. */
export const BRUSH_THRESHOLD = 60;

const colorOf = seriesColor;

/** Height of the overview strip under a thinned chart: the whole series, with the range slider over it. */
export const OVERVIEW_HEIGHT = 44;

function annotationsOf(content: Chart): ReactNode[] {
  const fixed = content.yDomain !== undefined;
  return (content.annotations ?? []).map((a, i) => {
    const color = a.status ? STATUS_COLOR[a.status] : 'var(--color-text-secondary)';
    const label = a.label ? { value: a.label, position: 'insideTopRight' as const, fill: color, fontSize: 12 } : undefined;
    if (a.kind === 'line') {
      // A threshold above the data still shows unless the user fixed the range.
      const overflow = a.axis === 'y' && !fixed ? 'extendDomain' : 'hidden';
      const at = a.axis === 'y' ? { y: a.value } : { x: a.value };
      return <ReferenceLine key={`a${i}`} {...at} stroke={color} strokeDasharray="4 4" strokeWidth={1.5} label={label} ifOverflow={overflow} />;
    }
    const range = a.axis === 'y' ? { y1: a.from, y2: a.to } : { x1: a.from, x2: a.to };
    return <ReferenceArea key={`a${i}`} {...range} fill={color} fillOpacity={0.12} stroke="none" label={label} ifOverflow={a.axis === 'y' && !fixed ? 'extendDomain' : 'hidden'} />;
  });
}

/**
 * `hidden`: the series switched off, when the card renders the toggles itself (outside the deferred plot); without
 * it the chart keeps its own toggles above the plot.
 */
export function ChartView({ content, height, isWall = false, hidden: givenHidden }: { content: Chart; height: number; isWall?: boolean; hidden?: ReadonlySet<string> }) {
  const { kind, x, series, stacked, unit, yDomain, zoom } = content;
  const keys = useMemo(() => series.map((s) => s.key), [series]);
  // Bars stay whole: thinning would drop categories, which a bar chart names one by one.
  const isThinned = (kind === 'line' || kind === 'area') && content.data.length > DOWNSAMPLE_THRESHOLD;
  // A thinned chart gets its range slider on an overview of the whole series, and the plot shows the chosen window
  // thinned on its own: zooming in reaches the real points, which a slider over the thinned rows never would.
  const hasOverview = isThinned && !isWall;
  const overview = useMemo(() => (hasOverview ? downsampleRows(content.data, keys) : []), [hasOverview, content.data, keys]);
  const [range, setRange] = useState<RowRange>(null);
  const windowed = useMemo(() => (hasOverview ? windowRows(content.data, range) : content.data), [hasOverview, range, content.data]);
  const data = useMemo(() => (isThinned ? downsampleRows(windowed, keys) : content.data), [isThinned, windowed, content.data, keys]);
  const own = useSeriesVisibility(series);
  const hidden = givenHidden ?? own.hidden;
  const format = (v: unknown) => (typeof v === 'number' ? `${formatNumber(v)}${unit ? ` ${unit}` : ''}` : String(v));
  // Recharts' default cursor is a hard-coded light gray that disappears on a dark theme.
  const cursor = kind === 'bar' ? { fill: 'var(--color-background-muted)' } : { stroke: 'var(--color-border)' };
  const tooltip = <Tooltip contentStyle={tooltipStyle} cursor={cursor} formatter={(v) => format(v)} />;
  // On a wall nobody clicks: the static legend names the series; elsewhere the toggles above the chart do.
  const isToggled = hasSeriesToggles(content, isWall);
  const hasToggles = givenHidden === undefined && isToggled;
  const legend = !isToggled && series.length > 1 ? <Legend wrapperStyle={{ fontSize: 12 }} /> : null;
  const grid = <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" vertical={false} />;
  const xAxis = <XAxis dataKey={x} {...axis} />;
  // Full fr-FR numbers ("1 234 567") overflow a fixed axis; compact ticks plus a measured width never clip.
  const yAxis = (
    <YAxis {...axis} axisLine={false} width="auto" tickFormatter={(v: number) => formatCompact(v)} domain={yDomain ?? ['auto', 'auto']} allowDataOverflow={yDomain !== undefined} />
  );
  const brush =
    !hasOverview && !isWall && kind !== 'pie' && (zoom || data.length > BRUSH_THRESHOLD) ? (
      <Brush dataKey={x} height={24} stroke="var(--color-border)" fill="var(--color-background-card)" travellerWidth={8} />
    ) : null;
  const notes = annotationsOf(content);

  let chart;
  if (kind === 'pie') {
    const key = series[0]!.key;
    chart = (
      <PieChart>
        <Pie data={data} dataKey={key} nameKey={x} innerRadius="55%" outerRadius="85%" paddingAngle={2} stroke="var(--color-background-card)" isAnimationActive={false}>
          {data.map((_, i) => (
            <Cell key={i} fill={colorOf(i)} />
          ))}
        </Pie>
        {tooltip}
        <Legend wrapperStyle={{ fontSize: 12 }} />
      </PieChart>
    );
  } else if (kind === 'bar') {
    chart = (
      <BarChart data={data}>
        {grid}
        {xAxis}
        {yAxis}
        {tooltip}
        {legend}
        {notes}
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} name={s.label ?? s.key} hide={hidden.has(s.key)} fill={colorOf(i)} stackId={stacked ? 'stack' : undefined} radius={stacked ? 0 : [4, 4, 0, 0]} isAnimationActive={false} />
        ))}
        {brush}
      </BarChart>
    );
  } else if (kind === 'area') {
    chart = (
      <AreaChart data={data}>
        {grid}
        {xAxis}
        {yAxis}
        {tooltip}
        {legend}
        {notes}
        {series.map((s, i) => (
          <Area key={s.key} type="monotone" dataKey={s.key} name={s.label ?? s.key} hide={hidden.has(s.key)} stroke={colorOf(i)} fill={colorOf(i)} fillOpacity={0.18} stackId={stacked ? 'stack' : undefined} isAnimationActive={false} />
        ))}
        {brush}
      </AreaChart>
    );
  } else {
    chart = (
      <LineChart data={data}>
        {grid}
        {xAxis}
        {yAxis}
        {tooltip}
        {legend}
        {notes}
        {series.map((s, i) => (
          <Line key={s.key} type="monotone" dataKey={s.key} name={s.label ?? s.key} hide={hidden.has(s.key)} stroke={colorOf(i)} strokeWidth={2} dot={data.length <= 24} isAnimationActive={false} />
        ))}
        {brush}
      </LineChart>
    );
  }

  let plot = (
    <ResponsiveContainer width="100%" height={hasOverview ? Math.max(80, height - OVERVIEW_HEIGHT) : height}>
      {chart}
    </ResponsiveContainer>
  );
  if (hasOverview) {
    // The slider works in overview rows; the window is kept in rows of the full data, so a live append leaves it put.
    const { startIndex, endIndex } = overviewIndices(content.data, overview, range);
    const onRange = ({ startIndex: s, endIndex: e }: { startIndex?: number; endIndex?: number }) => {
      const next = rangeFromOverview(content.data, overview, s, e);
      if (next !== undefined) setRange(next);
    };
    plot = (
      <VStack gap={0}>
        {plot}
        <ResponsiveContainer width="100%" height={OVERVIEW_HEIGHT}>
          <LineChart data={overview} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
            <Brush dataKey={x} height={OVERVIEW_HEIGHT - 8} startIndex={startIndex} endIndex={endIndex} onChange={onRange} stroke="var(--color-border)" fill="var(--color-background-card)" travellerWidth={8}>
              <LineChart data={overview}>
                {series.map((s, i) => (hidden.has(s.key) ? null : <Line key={s.key} type="monotone" dataKey={s.key} stroke={colorOf(i)} strokeWidth={1} dot={false} isAnimationActive={false} />))}
              </LineChart>
            </Brush>
          </LineChart>
        </ResponsiveContainer>
      </VStack>
    );
  }
  if (!hasToggles) return plot;
  return (
    <VStack gap={2}>
      <SeriesToggles series={series} hidden={hidden} onToggle={own.toggle} />
      {plot}
    </VStack>
  );
}

type Kpi = z.infer<typeof KpiContent>;

export function Sparkline({ values, color }: { values: NonNullable<Kpi['sparkline']>; color: string }) {
  const data = values.map((v, i) => ({ i, v }));
  return (
    <ResponsiveContainer width="100%" height={44}>
      <AreaChart data={data} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
        <Area type="monotone" dataKey="v" stroke={color} fill={color} fillOpacity={0.15} strokeWidth={2} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
