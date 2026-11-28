import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { type ReactNode, ViewTransition } from 'react';

export type FeaturedGameSelection = readonly [
  title: ConsumerTitleCard | null,
  selectTitle: (title: ConsumerTitleCard) => void,
];

export function FeaturedGameTransition({
  enabled,
  part,
  children,
}: {
  enabled: boolean;
  part: 'hero' | 'logo';
  children: ReactNode;
}) {
  return (
    <ViewTransition
      name={enabled ? `romd-featured-${part}` : undefined}
      default="none"
      share={enabled ? 'auto' : 'none'}
    >
      {children}
    </ViewTransition>
  );
}
