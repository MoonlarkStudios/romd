import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { type ReactNode, ViewTransition } from 'react';

export type FeaturedGameSelection = readonly [
  title: ConsumerTitleCard | null,
  selectTitle: (title: ConsumerTitleCard) => void,
];

export function FeaturedGameTransition({
  enabled,
  titleId,
  part,
  children,
}: {
  enabled: boolean;
  titleId?: string;
  part: 'hero' | 'logo';
  children: ReactNode;
}) {
  return (
    <ViewTransition
      name={enabled && titleId ? `romd-featured-${part}-${titleId}` : undefined}
      default="none"
      share={enabled ? `romd-featured-${part}` : 'none'}
    >
      {children}
    </ViewTransition>
  );
}
