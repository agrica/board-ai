'use client';

import { Badge } from '@astryxdesign/core/Badge';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Heading, Text } from '@astryxdesign/core/Text';
import type { z } from 'zod';
import type { KanbanContent } from '@/lib/board/schema';
import { resolveOptionalHref } from './links';
import { SCROLL_HEIGHT, STATUS_DOT, STATUS_LABEL } from './status';

type Kanban = z.infer<typeof KanbanContent>;

export function KanbanBody({ content, size, label }: { content: Kanban; size: keyof typeof SCROLL_HEIGHT; label: string }) {
  return (
    <HStack
      gap={3}
      align="start"
      isScrollable
      style={{ maxHeight: SCROLL_HEIGHT[size] }}
      tabIndex={0}
      role="region"
      aria-label={label}
    >
      {content.columns.map((column) => {
        const items = content.items.filter((item) => item.column === column.id);
        return (
          <VStack key={column.id} gap={2} style={{ flex: '1 1 0', minWidth: 'calc(var(--spacing-10) * 4)' }} role="group" aria-label={`${column.label} (${items.length})`}>
            <HStack gap={2} align="center">
              {column.status ? <StatusDot variant={STATUS_DOT[column.status]} label={STATUS_LABEL[column.status]} tooltip={STATUS_LABEL[column.status]} /> : null}
              <Heading level={4} maxLines={1}>
                {column.label}
              </Heading>
              <Badge label={String(items.length)} />
            </HStack>
            {items.length === 0 ? (
              <Text type="supporting" color="secondary">Vide</Text>
            ) : (
              <List hasDividers density="compact" edge="flush">
                {items.map((item, i) => (
                  <ListItem
                    key={i}
                    label={item.label}
                    description={item.description}
                    href={resolveOptionalHref(item.href)}
                    endContent={
                      item.status || item.meta ? (
                        <VStack gap={0.5} align="end">
                          {item.meta ? <Text type="supporting" color="secondary">{item.meta}</Text> : null}
                          {item.status ? (
                            <HStack gap={1} align="center">
                              <StatusDot variant={STATUS_DOT[item.status]} label={STATUS_LABEL[item.status]} />
                              <Text type="supporting">{STATUS_LABEL[item.status]}</Text>
                            </HStack>
                          ) : null}
                        </VStack>
                      ) : undefined
                    }
                  />
                ))}
              </List>
            )}
          </VStack>
        );
      })}
    </HStack>
  );
}
