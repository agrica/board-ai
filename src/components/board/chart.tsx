'use client';

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { z } from 'zod';
import type { ChartContent, KpiContent } from '@/lib/board/schema';
import { formatNumber, SERIES_COLORS } from './status';

type Chart = z.infer<typeof ChartContent>;

const axis = { stroke: 'var(--color-border)', tick: { fill: 'var(--color-text-secondary)', fontSize: 12 }, tickLine: false };
const tooltipStyle = {
  backgroundColor: 'var(--color-background-card)',
  border: '1px solid var(--color-border)',
  borderRadius: 'var(--radius-md)',
  color: 'var(--color-text-primary)',
};

export function ChartView({ content, height }: { content: Chart; height: number }) {
  const { kind, x, series, data, stacked, unit } = content;
  const format = (v: unknown) => (typeof v === 'number' ? `${formatNumber(v)}${unit ? ` ${unit}` : ''}` : String(v));
  const tooltip = <Tooltip contentStyle={tooltipStyle} formatter={(v) => format(v)} />;
  const legend = series.length > 1 ? <Legend wrapperStyle={{ fontSize: 12 }} /> : null;
  const grid = <CartesianGrid stroke="var(--color-border)" strokeDasharray="3 3" vertical={false} />;
  const xAxis = <XAxis dataKey={x} {...axis} />;
  const yAxis = <YAxis {...axis} axisLine={false} width={48} tickFormatter={(v: number) => formatNumber(v)} />;

  let chart;
  if (kind === 'pie') {
    const key = series[0]!.key;
    chart = (
      <PieChart>
        <Pie data={data} dataKey={key} nameKey={x} innerRadius="55%" outerRadius="85%" paddingAngle={2} stroke="var(--color-background-card)">
          {data.map((_, i) => (
            <Cell key={i} fill={SERIES_COLORS[i % SERIES_COLORS.length]} />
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
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} name={s.label ?? s.key} fill={SERIES_COLORS[i % SERIES_COLORS.length]} stackId={stacked ? 'stack' : undefined} radius={stacked ? 0 : [4, 4, 0, 0]} isAnimationActive={false} />
        ))}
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
        {series.map((s, i) => {
          const color = SERIES_COLORS[i % SERIES_COLORS.length];
          return <Area key={s.key} type="monotone" dataKey={s.key} name={s.label ?? s.key} stroke={color} fill={color} fillOpacity={0.18} stackId={stacked ? 'stack' : undefined} isAnimationActive={false} />;
        })}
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
        {series.map((s, i) => (
          <Line key={s.key} type="monotone" dataKey={s.key} name={s.label ?? s.key} stroke={SERIES_COLORS[i % SERIES_COLORS.length]} strokeWidth={2} dot={data.length <= 24} isAnimationActive={false} />
        ))}
      </LineChart>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={height}>
      {chart}
    </ResponsiveContainer>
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
