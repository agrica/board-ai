'use client';

import { Banner } from '@astryxdesign/core/Banner';
import { Card } from '@astryxdesign/core/Card';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Markdown } from '@astryxdesign/core/Markdown';
import { MetadataList, MetadataListItem } from '@astryxdesign/core/MetadataList';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Table } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { Token } from '@astryxdesign/core/Token';
import type { ReactNode } from 'react';
import type { CardContentT, CardT, StatusT } from '@/lib/board/schema';
import { ChartView, Sparkline } from './chart';
import {
  formatNumber,
  formatPercent,
  HEIGHT,
  isIsoDate,
  SCROLL_HEIGHT,
  SERIES_COLORS,
  STATUS_DOT,
  STATUS_LABEL,
  TONE_DOT,
  TONE_LABEL,
} from './status';

type Size = keyof typeof HEIGHT;
type Of<T extends CardContentT['type']> = Extract<CardContentT, { type: T }>;

function StatusLabel({ status }: { status: StatusT }) {
  return (
    <HStack gap={1.5} align="center">
      <StatusDot variant={STATUS_DOT[status]} label={STATUS_LABEL[status]} />
      <Text type="supporting">{STATUS_LABEL[status]}</Text>
    </HStack>
  );
}

function When({ value }: { value: string }) {
  return isIsoDate(value) ? <Timestamp value={value} format="auto" /> : <Text type="supporting" color="secondary">{value}</Text>;
}

function Scroll({ size, children }: { size: Size; children: ReactNode }) {
  return (
    <VStack isScrollable style={{ maxHeight: SCROLL_HEIGHT[size] }}>
      {children}
    </VStack>
  );
}

function KpiBody({ content }: { content: Of<'kpi'> }) {
  const { value, unit, caption, delta, status, sparkline } = content;
  const sentiment = delta?.sentiment ?? (delta?.direction === 'up' ? 'positive' : delta?.direction === 'down' ? 'negative' : 'neutral');
  const arrow = delta?.direction === 'up' ? '▲' : delta?.direction === 'down' ? '▼' : '●';
  const trendColor =
    status === 'error' ? 'var(--color-text-error)' : status === 'warning' ? 'var(--color-text-warning)' : SERIES_COLORS[0]!;
  return (
    <VStack gap={2}>
      <HStack gap={1.5} align="end" wrap="wrap">
        <Text type="display-2" weight="semibold" hasTabularNumbers>
          {typeof value === 'number' ? formatNumber(value) : value}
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
      {sparkline && sparkline.length > 1 ? <Sparkline values={sparkline} color={trendColor} /> : null}
    </VStack>
  );
}

function TableBody({ content, size }: { content: Of<'table'>; size: Size }) {
  type Row = Record<string, string | number | boolean | null> & { __row: number };
  const rows: Row[] = content.rows.map((row, index) => ({ ...row, __row: index }));
  const columns = content.columns.map((col) => ({
    key: col.key,
    header: col.header,
    align: col.align,
    renderCell: (row: Row) => {
      const v = row[col.key];
      if (v === null || v === undefined || v === '') return <Text color="secondary">—</Text>;
      switch (col.format) {
        case 'number':
          return <Text hasTabularNumbers>{typeof v === 'number' ? formatNumber(v) : String(v)}</Text>;
        case 'percent':
          return <Text hasTabularNumbers>{typeof v === 'number' ? formatPercent(v) : String(v)}</Text>;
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
    <Scroll size={size}>
      <Table data={rows} columns={columns} idKey={(row) => row.__row} density={content.density ?? 'compact'} hasHover />
    </Scroll>
  );
}

function ListBody({ content, size }: { content: Of<'list'>; size: Size }) {
  return (
    <Scroll size={size}>
      <List hasDividers density="compact" edge="flush" listStyle={content.ordered ? 'decimal' : 'none'}>
        {content.items.map((item, i) => (
          <ListItem
            key={i}
            label={item.label}
            description={item.description}
            href={item.href}
            startContent={item.status ? <StatusDot variant={STATUS_DOT[item.status]} label={STATUS_LABEL[item.status]} /> : undefined}
            endContent={item.meta ? <Text type="supporting" color="secondary">{item.meta}</Text> : undefined}
          />
        ))}
      </List>
    </Scroll>
  );
}

function StatusBody({ content, size }: { content: Of<'status'>; size: Size }) {
  return (
    <Scroll size={size}>
      <List hasDividers density="compact" edge="flush">
        {content.items.map((item, i) => (
          <ListItem
            key={i}
            label={item.label}
            description={item.detail}
            startContent={<StatusDot variant={STATUS_DOT[item.status]} label={STATUS_LABEL[item.status]} isPulsing={item.status === 'error'} />}
            endContent={
              item.updatedAt ? <Timestamp value={item.updatedAt} format="relative_short" isLive /> : <Text type="supporting" color="secondary">{STATUS_LABEL[item.status]}</Text>
            }
          />
        ))}
      </List>
    </Scroll>
  );
}

function ProgressBody({ content }: { content: Of<'progress'> }) {
  const variant = { ok: 'success', warning: 'warning', error: 'error', info: 'accent', unknown: 'neutral' } as const;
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
          variant={item.status ? variant[item.status] : 'accent'}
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

function TimelineBody({ content, size }: { content: Of<'timeline'>; size: Size }) {
  return (
    <Scroll size={size}>
      <List hasDividers density="compact" edge="flush">
        {content.events.map((event, i) => (
          <ListItem
            key={i}
            label={event.label}
            description={event.description}
            align="first-line"
            startContent={<StatusDot variant={STATUS_DOT[event.status ?? 'unknown']} label={STATUS_LABEL[event.status ?? 'unknown']} />}
            endContent={<When value={event.time} />}
          />
        ))}
      </List>
    </Scroll>
  );
}

function CardBody({ card }: { card: CardT }) {
  const size: Size = card.size ?? 'md';
  const content = card.content;
  switch (content.type) {
    case 'kpi':
      return <KpiBody content={content} />;
    case 'table':
      return <TableBody content={content} size={size} />;
    case 'list':
      return <ListBody content={content} size={size} />;
    case 'status':
      return <StatusBody content={content} size={size} />;
    case 'progress':
      return <ProgressBody content={content} />;
    case 'chart':
      return <ChartView content={content} height={HEIGHT[size]} />;
    case 'metadata':
      return <MetadataBody content={content} />;
    case 'timeline':
      return <TimelineBody content={content} size={size} />;
    case 'markdown':
      return (
        <Scroll size={size}>
          <Markdown density="compact" headingLevelStart={4} contentWidth="100%">
            {content.markdown}
          </Markdown>
        </Scroll>
      );
    case 'code':
      return <CodeBlock code={content.code} language={content.language ?? 'plaintext'} title={content.filename} width="100%" maxHeight={SCROLL_HEIGHT[size]} size="sm" />;
    case 'alert':
      return <Banner status={content.status} title={content.message} description={content.description} collapsible={false} />;
  }
}

export function CardView({ card }: { card: CardT }) {
  const tone = card.tone && card.tone !== 'neutral' ? card.tone : null;
  return (
    <Card padding={4} height="100%">
      <VStack gap={3} height="100%" justify="between">
        <VStack gap={3}>
          <VStack gap={0.5}>
            <HStack gap={2} align="center">
              {tone ? <StatusDot variant={TONE_DOT[tone]} label={TONE_LABEL[tone]} tooltip={TONE_LABEL[tone]} /> : null}
              <Heading level={3} maxLines={1}>
                {card.title}
              </Heading>
            </HStack>
            {card.subtitle ? <Text type="supporting" color="secondary">{card.subtitle}</Text> : null}
          </VStack>
          <CardBody card={card} />
        </VStack>
        <HStack gap={2} align="center" justify="between">
          <Text type="supporting" color="secondary" maxLines={1}>
            {card.source ?? ''}
          </Text>
          <Timestamp value={card.updatedAt} format="relative_short" isLive />
        </HStack>
      </VStack>
    </Card>
  );
}
