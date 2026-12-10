'use client';

import { AppShell } from '@astryxdesign/core/AppShell';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { VStack } from '@astryxdesign/core/Layout';
import { List, ListItem } from '@astryxdesign/core/List';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { TopNav, TopNavHeading } from '@astryxdesign/core/TopNav';
import { ThemeMenu } from './theme-mode';
import { InstallButton } from './install-button';
import { HStack } from '@astryxdesign/core/Layout';
import { useEffect, useState } from 'react';
import type { BoardSummary } from '@/lib/board/schema';
import { useMessages } from '@/lib/i18n/react';
import { type Live, LiveIndicator, liveAfterError } from './live';

const CONNECT = 'claude mcp add --transport http board http://127.0.0.1:3333/api/mcp';

/** workspaces: names from the user's workspaces.json, each with its own boards at /w/<name>. */
export function HomeView({ initial, workspaces = [] }: { initial: BoardSummary[]; workspaces?: string[] }) {
  const { home: t, app } = useMessages();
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
    <AppShell topNav={<TopNav heading={<TopNavHeading heading={app.name} headingHref="/" subheading={app.tagline} />} endContent={
            <HStack gap={4} align="center">
              <LiveIndicator live={live} />
              <InstallButton />
              <ThemeMenu />
            </HStack>
          } />} height="auto" variant="surface">
      <VStack gap={6} padding={6} maxWidth={960}>
        <VStack gap={1}>
          <Heading level={1}>{t.heading}</Heading>
          <Text color="secondary">{t.intro}</Text>
        </VStack>
        {boards.length === 0 ? (
          <VStack gap={4}>
            <EmptyState
              title={t.emptyTitle}
              description={t.emptyDescription}
            />
            <Text type="supporting" color="secondary">
              {t.connectHint}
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
                description={`${b.subtitle ? `${b.subtitle} · ` : ''}${t.cardCount(b.cardCount)} · ${b.id}`}
                endContent={<Timestamp value={b.updatedAt} format="relative" isLive />}
              />
            ))}
          </List>
        )}
        {workspaces.length > 0 ? (
          <VStack gap={2}>
            <Heading level={2}>{t.workspaces}</Heading>
            <Text color="secondary">{t.workspacesIntro}</Text>
            <List hasDividers edge="flush">
              {workspaces.map((name) => (
                <ListItem key={name} href={`/w/${name}`} label={name} description={`/api/mcp/${name}`} />
              ))}
            </List>
          </VStack>
        ) : null}
      </VStack>
    </AppShell>
  );
}
