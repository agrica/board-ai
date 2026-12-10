'use client';

import { AppShell } from '@astryxdesign/core/AppShell';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { TopNav, TopNavHeading } from '@astryxdesign/core/TopNav';
import { useEffect, useState } from 'react';
import type { BoardSummary } from '@/lib/board/schema';
import { type Live, LiveIndicator, liveAfterError } from './live';

const CONNECT = 'claude mcp add --transport http board http://127.0.0.1:3333/api/mcp';

export function HomeView({ initial }: { initial: BoardSummary[] }) {
  const [boards, setBoards] = useState(initial);
  const [live, setLive] = useState<Live>('connecting');

  useEffect(() => {
    const source = new EventSource('/api/boards/stream');
    source.addEventListener('open', () => setLive('live'));
    source.addEventListener('error', () => setLive(liveAfterError(source)));
    source.addEventListener('boards', (event) => {
      setBoards(JSON.parse((event as MessageEvent<string>).data) as BoardSummary[]);
      setLive('live');
    });
    return () => source.close();
  }, []);

  return (
    <AppShell topNav={<TopNav heading={<TopNavHeading heading="Board AI" headingHref="/" subheading="Tableaux locaux pilotés par MCP" />} endContent={<LiveIndicator live={live} />} />} height="auto" variant="surface">
      <VStack gap={6} padding={6} maxWidth={960}>
        <VStack gap={1}>
          <Heading level={1}>Boards</Heading>
          <Text color="secondary">Chaque board est un fichier JSON local dans data/boards, mis à jour en direct par les outils MCP.</Text>
        </VStack>
        {boards.length === 0 ? (
          <VStack gap={4}>
            <EmptyState
              title="Aucun board pour l'instant"
              description="Demandez à Claude d'afficher quelque chose sur le board : il le crée avec board_configure et board_put_cards."
            />
            <Text type="supporting" color="secondary">
              Serveur MCP (Streamable HTTP), déjà déclaré dans .mcp.json :
            </Text>
            <CodeBlock code={CONNECT} language="bash" />
          </VStack>
        ) : (
          <List hasDividers edge="flush">
            {boards.map((b) => (
              <ListItem
                key={b.id}
                href={`/b/${b.id}`}
                label={b.title}
                description={`${b.subtitle ? `${b.subtitle} · ` : ''}${b.cardCount} carte${b.cardCount > 1 ? 's' : ''} · ${b.id}`}
                endContent={<Timestamp value={b.updatedAt} format="relative" isLive />}
              />
            ))}
          </List>
        )}
      </VStack>
    </AppShell>
  );
}
