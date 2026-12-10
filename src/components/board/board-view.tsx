'use client';

import { AppShell } from '@astryxdesign/core/AppShell';
import { Banner } from '@astryxdesign/core/Banner';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid, GridSpan } from '@astryxdesign/core/Grid';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { TopNav, TopNavHeading } from '@astryxdesign/core/TopNav';
import { useEffect, useMemo, useState } from 'react';
import type { BoardT, CardT } from '@/lib/board/schema';
import { CardView, DEFAULT_SPAN } from './card-view';
import { type Live, LiveIndicator, liveAfterError } from './live';

/** Below this width a 12-column grid leaves cards too narrow for their charts and tables. */
const MEDIUM_COLUMNS = 6;

/**
 * Spans are written for the board's own column count: scale them to the grid actually shown so
 * cards keep their relative widths, rounding up so a small card never collapses to nothing.
 */
export function scaledSpan(span: number, boardColumns: number, cols: number): number {
  return Math.min(cols, Math.ceil((span * cols) / boardColumns));
}

type Width = 'wide' | 'medium' | 'narrow';

function CardGrid({ cards, columns, width }: { cards: CardT[]; columns: number; width: Width }) {
  const cols = width === 'narrow' ? 1 : width === 'medium' ? Math.min(MEDIUM_COLUMNS, columns) : columns;
  return (
    <Grid columns={cols} gap={4} align="stretch">
      {cards.map((card) => (
        <GridSpan key={card.id} columns={scaledSpan(card.span ?? DEFAULT_SPAN, columns, cols)}>
          <CardView card={card} />
        </GridSpan>
      ))}
    </Grid>
  );
}

const EXAMPLE = `Demandez par exemple à Claude :
  « Affiche sur le board l'état de ce dépôt git »
  « Fais un board de santé du projet (tests, types, lint) »`;

const EMPTY: CardT[] = [];

export function BoardView({ id, initial, initialFailure }: { id: string; initial: BoardT | null; initialFailure: string | null }) {
  const [board, setBoard] = useState<BoardT | null>(initial);
  const [failure, setFailure] = useState<string | null>(initialFailure);
  const [live, setLive] = useState<Live>('connecting');
  const narrow = useMediaQuery('(max-width: 900px)');
  const medium = useMediaQuery('(max-width: 1200px)');
  const width: Width = narrow ? 'narrow' : medium ? 'medium' : 'wide';

  useEffect(() => {
    const source = new EventSource(`/api/boards/${id}/stream`);
    source.addEventListener('open', () => setLive('live'));
    source.addEventListener('error', () => setLive(liveAfterError(source)));
    source.addEventListener('board', (event) => {
      setBoard(JSON.parse((event as MessageEvent<string>).data) as BoardT | null);
      setFailure(null);
      setLive('live');
    });
    source.addEventListener('failure', (event) => {
      setFailure((JSON.parse((event as MessageEvent<string>).data) as { message: string }).message);
    });
    return () => source.close();
  }, [id]);

  useEffect(() => {
    document.title = `${board?.title ?? id} · Board AI`;
  }, [board?.title, id]);

  const columns = board?.columns ?? 12;
  // One pass over the cards per board push, instead of one filter per section on every render.
  const { loose, bySection } = useMemo(() => {
    const sectioned = new Map<string, CardT[]>();
    const unsectioned: CardT[] = [];
    for (const card of board?.cards ?? []) {
      if (!card.section) unsectioned.push(card);
      else sectioned.set(card.section, [...(sectioned.get(card.section) ?? []), card]);
    }
    return { loose: unsectioned, bySection: sectioned };
  }, [board?.cards]);

  // A board that exists but cannot be read is not missing: the empty state would wrongly invite creating it.
  const isEmpty = board ? board.cards.length === 0 && board.sections.length === 0 : !failure;

  const topNav = (
    <TopNav
      heading={<TopNavHeading heading={board?.title ?? id} headingHref={`/b/${id}`} superheading="Board AI" superheadingHref="/" />}
      endContent={
        <HStack gap={4} align="center">
          {board ? <Timestamp value={board.updatedAt} format="relative" isLive /> : null}
          <LiveIndicator live={live} />
        </HStack>
      }
    />
  );

  return (
    <AppShell topNav={topNav} height="auto" variant="surface">
      <VStack gap={8} padding={6}>
        <VStack gap={1}>
          <Heading level={1}>{board?.title ?? id}</Heading>
          {board?.subtitle ? (
            <Text type="large" color="secondary">
              {board.subtitle}
            </Text>
          ) : null}
        </VStack>
        {failure ? (
          <Banner
            status="error"
            title="Board illisible"
            description={failure}
            collapsible={false}
          >
            <Text type="supporting">Corrigez le fichier JSON du board, ou demandez à Claude de le réécrire avec board_configure.</Text>
          </Banner>
        ) : null}

        {isEmpty ? (
          <VStack gap={4} align="center">
            <EmptyState
              headingLevel={2}
              title={board ? 'Ce board est vide' : `Le board « ${id} » n'existe pas encore`}
              description="Il se remplit en direct quand Claude utilise les outils MCP board_configure et board_put_cards."
            />
            <CodeBlock code={EXAMPLE} hasCopyButton={false} hasLanguageLabel={false} />
          </VStack>
        ) : null}

        {loose.length > 0 ? <CardGrid cards={loose} columns={columns} width={width} /> : null}

        {board?.sections.map((section) => {
          const cards = bySection.get(section.id) ?? EMPTY;
          return (
            <VStack key={section.id} gap={4}>
              <VStack gap={1}>
                <Heading level={2}>{section.title}</Heading>
                {section.description ? <Text color="secondary">{section.description}</Text> : null}
              </VStack>
              {cards.length > 0 ? (
                <CardGrid cards={cards} columns={columns} width={width} />
              ) : (
                <Text type="supporting" color="secondary">
                  Aucune carte pour l'instant.
                </Text>
              )}
            </VStack>
          );
        })}
      </VStack>
    </AppShell>
  );
}
