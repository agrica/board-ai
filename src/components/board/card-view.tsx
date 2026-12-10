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
import { memo, type ReactNode } from 'react';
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

function StatusLabel({ status, isPulsing }: { status: StatusT; isPulsing?: boolean }) {
  return (
    <HStack gap={1.5} align="center">
      <StatusDot variant={STATUS_DOT[status]} label={STATUS_LABEL[status]} isPulsing={isPulsing} />
      <Text type="supporting">{STATUS_LABEL[status]}</Text>
    </HStack>
  );
}

function When({ value }: { value: string }) {
  return isIsoDate(value) ? <Timestamp value={value} format="auto" /> : <Text type="supporting" color="secondary">{value}</Text>;
}

/** Cards without an explicit span take a third of the default 12-column board. */
export const DEFAULT_SPAN = 4;

/**
 * A scrollable box must be reachable by keyboard to be scrolled without a mouse,
 * and once focusable it needs a name so screen readers announce what it holds.
 */
function Scroll({ size, label, children }: { size: Size; label: string; children: ReactNode }) {
  return (
    <VStack isScrollable style={{ maxHeight: SCROLL_HEIGHT[size] }} tabIndex={0} role="region" aria-label={label}>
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

function TableBody({ content, size, label }: { content: Of<'table'>; size: Size; label: string }) {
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
    <Scroll size={size} label={label}>
      <Table data={rows} columns={columns} idKey={(row) => row.__row} density={content.density ?? 'compact'} hasHover />
    </Scroll>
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
            href={item.href}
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

function StatusBody({ content, size, label }: { content: Of<'status'>; size: Size; label: string }) {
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
                {item.updatedAt ? <Timestamp value={item.updatedAt} format="relative_short" isLive /> : null}
                <StatusLabel status={item.status} isPulsing={item.status === 'error'} />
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

function CardBody({ card }: { card: CardT }) {
  const size: Size = card.size ?? 'md';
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
      return <StatusBody content={content} size={size} label={label} />;
    case 'progress':
      return <ProgressBody content={content} />;
    case 'chart':
      return <ChartView content={content} height={HEIGHT[size]} />;
    case 'metadata':
      return <MetadataBody content={content} />;
    case 'timeline':
      return <TimelineBody content={content} size={size} label={label} />;
    case 'markdown':
      return (
        <Scroll size={size} label={label}>
          <Markdown density="compact" headingLevelStart={4} contentWidth="100%">
            {content.markdown}
          </Markdown>
        </Scroll>
      );
    case 'code':
      return <CodeBlock code={content.code} language={content.language ?? 'plaintext'} title={content.filename} width="100%" maxHeight={SCROLL_HEIGHT[size]} size="sm" />;
    case 'alert':
      return <Banner status={content.status} title={content.message} description={content.description} collapsible={false} />;
    default: {
      // Fails to compile when the schema gains a card type this switch does not render.
      const unreachable: never = content;
      return unreachable;
    }
  }
}

type CardViewProps = { card: CardT };

function CardViewImpl({ card }: { card: CardT }) {
  const tone = card.tone && card.tone !== 'neutral' ? card.tone : null;
  return (
    <Card padding={4} height="100%">
      <VStack gap={3} height="100%" justify="between">
        <VStack gap={3}>
          <VStack gap={0.5}>
            <HStack gap={2} align="center">
              {tone ? <StatusDot variant={TONE_DOT[tone]} label={TONE_LABEL[tone]} tooltip={TONE_LABEL[tone]} /> : null}
              <Heading level={3} maxLines={2}>
                {card.title}
              </Heading>
            </HStack>
            {card.subtitle ? <Text type="supporting" color="secondary">{card.subtitle}</Text> : null}
          </VStack>
          <CardBody card={card} />
        </VStack>
        <HStack gap={2} align="center" justify="between">
          {/* The tone dot alone would carry its meaning by color only: its label is repeated here as text. */}
          {tone || card.source ? (
            <Text type="supporting" color="secondary" maxLines={1}>
              {[tone ? TONE_LABEL[tone] : null, card.source].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
          <Timestamp value={card.updatedAt} format="relative_short" isLive />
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
