'use client';

import { HStack, VStack } from '@astryxdesign/core/Layout';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import type { z } from 'zod';
import type { GaugeContent, StatusT } from '@/lib/board/schema';
import { useFormatters, useMessages } from '@/lib/i18n/react';
import { SERIES_COLORS, STATUS_COLOR, STATUS_DOT } from './status';

type Gauge = z.infer<typeof GaugeContent>;
type Item = Gauge['items'][number];

const GAUGE_MAX_HEIGHT = 120;

/** The status of the last threshold at or below the value; none below the first threshold or without thresholds. */
export function gaugeStatus(item: Item): StatusT | undefined {
  let status: StatusT | undefined;
  for (const t of item.thresholds ?? []) if (item.value >= t.at) status = t.status;
  return status;
}

function GaugeItem({ item, maxHeight }: { item: Item; maxHeight: number }) {
  const t = useMessages().card;
  const f = useFormatters();
  const formatNumber = (v: number) => f.number.format(v);
  const min = item.min ?? 0;
  const max = item.max ?? 100;
  // An out-of-range value still prints as is; only the arc is clamped so it never wraps past either end.
  const filled = Math.min(Math.max(item.value, min), max) - min;
  const status = gaugeStatus(item);
  const color = status ? STATUS_COLOR[status] : SERIES_COLORS[0]!;
  const data = [{ v: filled }, { v: max - min - filled }];
  const value = `${formatNumber(item.value)}${item.unit ? ` ${item.unit}` : ''}`;
  return (
    <VStack gap={1} align="center" style={{ flex: '1 1 0', minWidth: 'calc(var(--spacing-10) * 3)' }}>
      {/* A 2:1 box with the center on its bottom edge: a radius of 200% of recharts' max radius (half the shorter side) fills it exactly. */}
      <ResponsiveContainer width="100%" aspect={2} maxHeight={maxHeight}>
        <PieChart
          margin={{ top: 0, right: 0, bottom: 0, left: 0 }}
          // Off: the layer makes each gauge an empty Tab stop, with no tooltip to reach and the value already shown as text.
          accessibilityLayer={false}
          role="img" aria-label={t.gaugeLabel(item.label, value, formatNumber(min), formatNumber(max))}>
          <Pie
            data={data}
            dataKey="v"
            startAngle={180}
            endAngle={0}
            cy="100%"
            innerRadius="140%"
            outerRadius="200%"
            stroke="none"
            isAnimationActive={false}
          >
            <Cell fill={color} />
            <Cell fill="var(--color-background-muted)" />
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <Text type="large" weight="semibold" hasTabularNumbers>
        {value}
      </Text>
      <Text type="supporting" justify="center">{item.label}</Text>
      {status ? (
        <HStack gap={1.5} align="center">
          <StatusDot variant={STATUS_DOT[status]} label={t.status[status]} />
          <Text type="supporting">{t.status[status]}</Text>
        </HStack>
      ) : null}
      {item.caption ? <Text type="supporting" color="secondary" justify="center">{item.caption}</Text> : null}
    </VStack>
  );
}

/** maxHeight: the arc's largest height (a desktop widget gives the room it has; 120 elsewhere). */
export function GaugeBody({ content, maxHeight = GAUGE_MAX_HEIGHT }: { content: Gauge; maxHeight?: number }) {
  return (
    <HStack gap={4} wrap="wrap" align="start">
      {content.items.map((item, i) => (
        <GaugeItem key={i} item={item} maxHeight={maxHeight} />
      ))}
    </HStack>
  );
}
