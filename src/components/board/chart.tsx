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
  ComposedChart,
  Funnel,
  FunnelChart,
  LabelList,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart,
  RadialBar,
  RadialBarChart,
  Rectangle,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Sankey,
  Scatter,
  ScatterChart,
  SunburstChart,
  Tooltip,
  Treemap,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import type { z } from 'zod';
import { chartTree, isCartesian, sankeyGraph, type TreeNode } from '@/lib/board/chart-shapes';
import type { ChartContent, KpiContent } from '@/lib/board/schema';
import { useFormatters } from '@/lib/i18n/react';
import { DOWNSAMPLE_THRESHOLD, downsampleRows, overviewIndices, rangeFromOverview, type RowRange, windowRows } from './chart-data';
import { hasSeriesToggles, seriesColor, SeriesToggles, useSeriesVisibility } from './chart-series';
import { STATUS_COLOR } from './status';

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

/** Separates marks with the card's own background, so slices and tiles read apart on either theme. */
const CARD = 'var(--color-background-card)';

type Row = Chart['data'][number];
const num = (v: Row[string] | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One series of a scatter chart as points; rows without a numeric x or y are left out. */
export function scatterPoints(data: readonly Row[], x: string, key: string, sizeKey?: string) {
  return data.flatMap((row) => {
    const px = num(row[x]);
    const py = num(row[key]);
    if (px === null || py === null) return [];
    return [{ x: px, y: py, ...(sizeKey ? { z: num(row[sizeKey]) ?? 0 } : {}) }];
  });
}

/** Rows of a one-value chart as {name, value, fill}, each in its own color (radial bars, funnel). */
export function namedValues(content: Chart) {
  const key = content.series[0]!.key;
  return content.data.map((row, i) => ({ name: String(row[content.x] ?? ''), value: Math.max(0, num(row[key]) ?? 0), fill: colorOf(i) }));
}

type ColoredNode = {
  name: string;
  value: number;
  fill: string;
  children?: ColoredNode[];
};

/** The hierarchy of a treemap or sunburst; each top-level branch keeps one color down to its leaves. */
export function coloredTree(content: Chart): ColoredNode[] {
  const paint = (node: TreeNode, fill: string): ColoredNode => ({ name: node.name, value: node.value, fill, ...(node.children ? { children: node.children.map((c) => paint(c, fill)) } : {}) });
  return chartTree(content.data, content.x, content.series[0]!.key, content.parentKey).map((node, i) => paint(node, colorOf(i)));
}

/** A treemap tile: parents are drawn under their children, so only the leaves carry a name, when it fits. */
function TreemapTile(props: { x?: number; y?: number; width?: number; height?: number; depth?: number; name?: string; fill?: string; children?: unknown }) {
  const { x = 0, y = 0, width = 0, height = 0, depth = 0, name, fill } = props;
  if (depth === 0) return null;
  const isLeaf = !Array.isArray(props.children) || props.children.length === 0;
  return (
    <g>
      {/* A tint, not a solid fill: the name stays readable in the theme's own text color, light or dark. */}
      <rect x={x} y={y} width={width} height={height} fill={fill} fillOpacity={isLeaf ? 0.45 : 0} stroke={CARD} strokeWidth={isLeaf ? 1 : 3} />
      {isLeaf && width > 48 && height > 20 ? (
        <text x={x + 6} y={y + 16} fill="var(--color-text-primary)" stroke="none" fontSize={12}>
          {name && name.length * 7 > width - 12 ? name.slice(0, Math.max(1, Math.floor((width - 12) / 7) - 1)) + '…' : name}
        </text>
      ) : null}
    </g>
  );
}

/** A sankey node with its name: sinks (no outgoing flow, at the right edge) are labeled on their left. */
function SankeyBox({ x, y, width, height, index, payload }: { x: number; y: number; width: number; height: number; index: number; payload: { name?: string; targetLinks?: unknown[] } }) {
  // recharts lists a node's outgoing links under targetLinks (the links toward its targets).
  const isSink = !payload.targetLinks?.length;
  return (
    <g>
      <Rectangle x={x} y={y} width={width} height={height} fill={colorOf(index)} />
      <text x={isSink ? x - 6 : x + width + 6} y={y + height / 2} textAnchor={isSink ? 'end' : 'start'} dominantBaseline="middle" fill="var(--color-text-primary)" fontSize={12}>
        {payload.name}
      </text>
    </g>
  );
}

/** Height of the overview strip under a thinned chart: the whole series, with the range slider over it. */
export const OVERVIEW_HEIGHT = 44;

/** `swap`: a horizontal bar chart, whose values run along x and categories along y. */
function annotationsOf(content: Chart, swap = false): ReactNode[] {
  const fixed = content.yDomain !== undefined;
  return (content.annotations ?? []).map((a, i) => {
    const color = a.status ? STATUS_COLOR[a.status] : 'var(--color-text-secondary)';
    const label = a.label ? { value: a.label, position: 'insideTopRight' as const, fill: color, fontSize: 12 } : undefined;
    if (a.kind === 'line') {
      // A threshold above the data still shows unless the user fixed the range.
      const overflow = a.axis === 'y' && !fixed ? 'extendDomain' : 'hidden';
      const at = (a.axis === 'y') !== swap ? { y: a.value } : { x: a.value };
      return <ReferenceLine key={`a${i}`} {...at} stroke={color} strokeDasharray="4 4" strokeWidth={1.5} label={label} ifOverflow={overflow} />;
    }
    const range = ((a.axis ?? 'x') === 'y') !== swap ? { y1: a.from, y2: a.to } : { x1: a.from, x2: a.to };
    return <ReferenceArea key={`a${i}`} {...range} fill={color} fillOpacity={0.12} stroke="none" label={label} ifOverflow={a.axis === 'y' && !fixed ? 'extendDomain' : 'hidden'} />;
  });
}

/**
 * `hidden`: the series switched off, when the card renders the toggles itself (outside the deferred plot); without
 * it the chart keeps its own toggles above the plot.
 */
export function ChartView({ content, height, isWall = false, hidden: givenHidden }: { content: Chart; height: number; isWall?: boolean; hidden?: ReadonlySet<string> }) {
  const f = useFormatters();
  const formatNumber = (v: number) => f.number.format(v);
  const formatCompact = (v: number) => f.compact.format(v);
  const { kind, x, series, stacked, unit, yDomain, zoom } = content;
  const horizontal = kind === 'bar' && content.horizontal === true;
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
  const cursor = kind === 'bar' || kind === 'composed' ? { fill: 'var(--color-background-muted)' } : { stroke: 'var(--color-border)' };
  const tooltip = <Tooltip contentStyle={tooltipStyle} cursor={cursor} formatter={(v) => format(v)} />;
  // On a wall nobody clicks: the static legend names the series; elsewhere the toggles above the chart do.
  const isToggled = hasSeriesToggles(content, isWall);
  const hasToggles = givenHidden === undefined && isToggled;
  const legend = !isToggled && series.length > 1 ? <Legend wrapperStyle={{ fontSize: 12 }} /> : null;
  const grid = <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" vertical={false} />;
  const xAxis = <XAxis dataKey={x} {...axis} />;
  // Full numbers ("1 234 567") overflow a fixed axis; compact ticks plus a measured width never clip.
  // Bars and areas are read from zero: a composed chart's fitted range would otherwise cut them short.
  const fromZero = kind === 'composed' && series.some((s) => s.type === 'bar' || s.type === 'area');
  const yAxis = (
    <YAxis
      {...axis}
      axisLine={false}
      width="auto"
      tickFormatter={(v: number) => formatCompact(v)}
      domain={yDomain ?? (fromZero ? [(min: number) => Math.min(0, min), 'auto'] : ['auto', 'auto'])}
      allowDataOverflow={yDomain !== undefined}
    />
  );
  const brush =
    // recharts' slider only runs along a horizontal category axis.
    !hasOverview && !isWall && isCartesian(kind) && !horizontal && (zoom || data.length > BRUSH_THRESHOLD) ? (
      <Brush dataKey={x} height={24} stroke="var(--color-border)" fill="var(--color-background-card)" travellerWidth={8} />
    ) : null;
  const notes = annotationsOf(content, horizontal);
  const items = useMemo(() => (kind === 'radialBar' || kind === 'funnel' ? namedValues(content) : []), [kind, content]);
  const tree = useMemo(() => (kind === 'treemap' || kind === 'sunburst' ? coloredTree(content) : []), [kind, content]);
  const flows = useMemo(() => (kind === 'sankey' ? sankeyGraph(content.data, x, content.targetKey ?? '', series[0]!.key) : { nodes: [], links: [] }), [kind, content, x, series]);

  let chart;
  switch (kind) {
    case 'pie':
      chart = (
        <PieChart>
          <Pie data={data} dataKey={series[0]!.key} nameKey={x} innerRadius="55%" outerRadius="85%" paddingAngle={2} stroke={CARD} isAnimationActive={false}>
            {data.map((_, i) => (
              <Cell key={i} fill={colorOf(i)} />
            ))}
          </Pie>
          {tooltip}
          <Legend wrapperStyle={{ fontSize: 12 }} />
        </PieChart>
      );
      break;
    case 'bar':
      chart = horizontal ? (
        <BarChart data={data} layout="vertical">
          <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" horizontal={false} />
          <XAxis type="number" {...axis} tickFormatter={(v: number) => formatCompact(v)} domain={yDomain ?? ['auto', 'auto']} allowDataOverflow={yDomain !== undefined} />
          <YAxis type="category" dataKey={x} {...axis} axisLine={false} width="auto" />
          {tooltip}
          {legend}
          {notes}
          {series.map((s, i) => (
            <Bar key={s.key} dataKey={s.key} name={s.label ?? s.key} hide={hidden.has(s.key)} fill={colorOf(i)} stackId={stacked ? 'stack' : undefined} radius={stacked ? 0 : [0, 4, 4, 0]} isAnimationActive={false} />
          ))}
        </BarChart>
      ) : (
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
      break;
    case 'area':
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
      break;
    case 'composed':
      chart = (
        <ComposedChart data={data}>
          {grid}
          {xAxis}
          {yAxis}
          {tooltip}
          {legend}
          {notes}
          {series.map((s, i) => {
            const common = { dataKey: s.key, name: s.label ?? s.key, hide: hidden.has(s.key), isAnimationActive: false };
            // Each type stacks with its own kind only: a line stacked on bars would read as a total it is not.
            const stackId = stacked ? (s.type ?? 'line') : undefined;
            if (s.type === 'bar') return <Bar key={s.key} {...common} fill={colorOf(i)} stackId={stackId} radius={stacked ? 0 : [4, 4, 0, 0]} />;
            if (s.type === 'area') return <Area key={s.key} {...common} type="monotone" stroke={colorOf(i)} fill={colorOf(i)} fillOpacity={0.18} stackId={stackId} />;
            return <Line key={s.key} {...common} type="monotone" stroke={colorOf(i)} strokeWidth={2} dot={data.length <= 24} />;
          })}
          {brush}
        </ComposedChart>
      );
      break;
    case 'scatter': {
      const sizeKey = content.sizeKey;
      chart = (
        <ScatterChart>
          <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" />
          <XAxis type="number" dataKey="x" name={x} {...axis} tickFormatter={(v: number) => formatCompact(v)} domain={['auto', 'auto']} />
          <YAxis type="number" dataKey="y" {...axis} axisLine={false} width="auto" tickFormatter={(v: number) => formatCompact(v)} domain={yDomain ?? ['auto', 'auto']} allowDataOverflow={yDomain !== undefined} />
          {/* Without a size field every point gets the same area; with one, areas run from small to large dots. */}
          <ZAxis type="number" dataKey="z" name={sizeKey} range={sizeKey ? [24, 480] : [48, 48]} />
          {tooltip}
          {legend}
          {notes}
          {series.map((s, i) => (
            <Scatter key={s.key} name={s.label ?? s.key} data={scatterPoints(data, x, s.key, sizeKey)} hide={hidden.has(s.key)} fill={colorOf(i)} fillOpacity={0.75} isAnimationActive={false} />
          ))}
        </ScatterChart>
      );
      break;
    }
    case 'radar':
      chart = (
        <RadarChart data={data} outerRadius="75%">
          <PolarGrid stroke="var(--color-border)" />
          <PolarAngleAxis dataKey={x} tick={axis.tick} />
          {/* Ticks between the first two axes, so they never sit on an axis label. */}
          <PolarRadiusAxis tick={axis.tick} axisLine={false} tickFormatter={(v: number) => formatCompact(v)} angle={90 - 180 / Math.max(1, data.length)} />
          {tooltip}
          {legend}
          {series.map((s, i) => (
            <Radar key={s.key} dataKey={s.key} name={s.label ?? s.key} hide={hidden.has(s.key)} stroke={colorOf(i)} fill={colorOf(i)} fillOpacity={0.2} isAnimationActive={false} />
          ))}
        </RadarChart>
      );
      break;
    case 'radialBar':
      chart = (
        <RadialBarChart data={items} innerRadius="20%" outerRadius="95%" startAngle={90} endAngle={-270} barCategoryGap="12%">
          {/* A full turn is yDomain's max when given (100 for percentages), else the largest value. */}
          <PolarAngleAxis type="number" domain={yDomain ?? [0, 'auto']} tick={false} axisLine={false} />
          <RadialBar dataKey="value" background={{ fill: 'var(--color-background-muted)' }} cornerRadius={4} isAnimationActive={false} />
          {tooltip}
          <Legend wrapperStyle={{ fontSize: 12 }} />
        </RadialBarChart>
      );
      break;
    case 'funnel':
      chart = (
        <FunnelChart>
          {tooltip}
          <Funnel data={items} dataKey="value" nameKey="name" stroke={CARD} isAnimationActive={false}>
            <LabelList position="right" dataKey="name" fill="var(--color-text-secondary)" stroke="none" fontSize={12} />
          </Funnel>
        </FunnelChart>
      );
      break;
    case 'treemap':
      chart = (
        <Treemap data={tree} dataKey="value" nameKey="name" stroke={CARD} content={<TreemapTile />} isAnimationActive={false}>
          {tooltip}
        </Treemap>
      );
      break;
    case 'sunburst':
      chart = (
        // Sized by CSS rather than ResponsiveContainer, whose cloned width and height the sunburst does not take; the
        // root needs its total, from which every ring's angles are computed.
        <SunburstChart responsive width="100%" height={height} data={{ name: '', value: tree.reduce((sum, node) => sum + node.value, 0), children: tree }} dataKey="value" nameKey="name" stroke={CARD} textOptions={{ fill: 'var(--color-text-primary)', fontSize: 11 }}>
          {tooltip}
        </SunburstChart>
      );
      break;
    case 'sankey':
      chart = (
        <Sankey data={flows} nameKey="name" dataKey="value" nodePadding={16} nodeWidth={10} margin={{ top: 8, right: 8, bottom: 8, left: 8 }} node={SankeyBox} link={{ stroke: 'var(--color-text-secondary)', strokeOpacity: 0.25 }}>
          {tooltip}
        </Sankey>
      );
      break;
    default:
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

  let plot =
    kind === 'sunburst' ? (
      chart
    ) : (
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
