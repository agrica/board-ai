'use client';

import { AppShell } from '@astryxdesign/core/AppShell';
import { Banner } from '@astryxdesign/core/Banner';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid, GridSpan } from '@astryxdesign/core/Grid';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { TopNav, TopNavHeading } from '@astryxdesign/core/TopNav';
import { useEffect, useState } from 'react';
import type { BoardT, CardT } from '@/lib/board/schema';
import { CardView } from './card-view';

type Live = 'connecting' | 'live' | 'offline';
const LIVE_LABEL: Record<Live, string> = { connecting: 'Connexion…', live: 'En direct', offline: 'Hors ligne, reconnexion…' };

function CardGrid({ cards, columns, narrow }: { cards: CardT[]; columns: number; narrow: boolean }) {
  const cols = narrow ? 1 : columns;
  return (
    <Grid columns={cols} gap={4} align="stretch">
      {cards.map((card) => (
        <GridSpan key={card.id} columns={Math.min(card.span ?? 4, cols)}>
          <CardView card={card} />
        </GridSpan>
      ))}
    </Grid>
  );
}

const EXAMPLE = `Demande par exemple à Claude :
  « Affiche sur le board l'état de ce dépôt git »
  « Fais un board de santé du projet (tests, types, lint) »`;

export function BoardView({ id, initial, initialFailure }: { id: string; initial: BoardT | null; initialFailure: string | null }) {
  const [board, setBoard] = useState<BoardT | null>(initial);
  const [failure, setFailure] = useState<string | null>(initialFailure);
  const [live, setLive] = useState<Live>('connecting');
  const narrow = useMediaQuery('(max-width: 900px)');

  useEffect(() => {
    const source = new EventSource(`/api/boards/${id}/stream`);
    source.addEventListener('open', () => setLive('live'));
    source.addEventListener('error', () => setLive('offline'));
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
  const loose = board?.cards.filter((c) => !c.section) ?? [];

  const topNav = (
    <TopNav
      heading={<TopNavHeading heading={board?.title ?? id} headingHref={`/b/${id}`} superheading="Board AI" superheadingHref="/" />}
      endContent={
        <HStack gap={4} align="center">
          {board ? <Timestamp value={board.updatedAt} format="relative" isLive /> : null}
          <HStack gap={1.5} align="center">
            <StatusDot
              variant={live === 'live' ? 'success' : live === 'offline' ? 'error' : 'neutral'}
              label={LIVE_LABEL[live]}
              isPulsing={live === 'live'}
            />
            <Text type="supporting">{LIVE_LABEL[live]}</Text>
          </HStack>
        </HStack>
      }
    />
  );

  return (
    <AppShell topNav={topNav} height="auto" variant="surface">
      <VStack gap={8} padding={6}>
        {board?.subtitle ? (
          <Text type="large" color="secondary">
            {board.subtitle}
          </Text>
        ) : null}
        {failure ? <Banner status="error" title="Board illisible" description={failure} collapsible={false} /> : null}

        {!board || (board.cards.length === 0 && board.sections.length === 0) ? (
          <VStack gap={4} align="center">
            <EmptyState
              title={board ? 'Ce board est vide' : `Le board « ${id} » n'existe pas encore`}
              description="Il se remplit en direct quand Claude utilise les outils MCP board_configure et board_put_cards."
            />
            <CodeBlock code={EXAMPLE} hasCopyButton={false} hasLanguageLabel={false} />
          </VStack>
        ) : null}

        {board && loose.length > 0 ? <CardGrid cards={loose} columns={columns} narrow={narrow} /> : null}

        {board?.sections.map((section) => {
          const cards = board.cards.filter((c) => c.section === section.id);
          return (
            <VStack key={section.id} gap={4}>
              <VStack gap={1}>
                <Heading level={2}>{section.title}</Heading>
                {section.description ? <Text color="secondary">{section.description}</Text> : null}
              </VStack>
              {cards.length > 0 ? (
                <CardGrid cards={cards} columns={columns} narrow={narrow} />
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
