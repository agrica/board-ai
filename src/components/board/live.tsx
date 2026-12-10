'use client';

import { HStack } from '@astryxdesign/core/Layout';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';

export type Live = 'connecting' | 'live' | 'offline' | 'closed';

const LIVE_LABEL: Record<Live, string> = {
  connecting: 'Connexion…',
  live: 'En direct',
  offline: 'Hors ligne, reconnexion…',
  closed: 'Déconnecté, rechargez la page',
};

const LIVE_DOT: Record<Live, StatusDotVariant> = { connecting: 'neutral', live: 'success', offline: 'warning', closed: 'error' };

/**
 * EventSource retries on its own after a network error, but gives up for good (readyState CLOSED)
 * on a non-200 or wrong content type: only a reload can bring the stream back then.
 */
export function liveAfterError(source: EventSource): Live {
  return source.readyState === EventSource.CLOSED ? 'closed' : 'offline';
}

export function LiveIndicator({ live }: { live: Live }) {
  return (
    <HStack gap={1.5} align="center">
      <StatusDot variant={LIVE_DOT[live]} label={LIVE_LABEL[live]} isPulsing={live === 'live'} />
      <Text type="supporting">{LIVE_LABEL[live]}</Text>
    </HStack>
  );
}
