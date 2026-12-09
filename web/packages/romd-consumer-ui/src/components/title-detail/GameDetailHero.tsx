import { Skeleton, Stack, Text, Title } from '@mantine/core';
import { type ReactNode, useState } from 'react';
import { ConsumerPresentation } from '../../ConsumerPresentation';
import { GameMetadataSkeleton } from '../metadata/GameMetadata';

export type GameDetailHeroProps = (
  | {
      name: string;
      loading?: false;
    }
  | {
      name?: never;
      loading: true;
    }
) & {
  backdrop?: ReactNode;
  poster?: ReactNode;
  logoUrl?: string | null;
  wrapLogo?: (logo: ReactNode) => ReactNode;
  metadata?: ReactNode;
  facts?: readonly (string | null | undefined)[];
  backAction?: ReactNode;
  actions?: ReactNode;
  releaseDetails?: ReactNode;
};

/** Data and actions belong to the host app; all visible composition belongs here. */
export function GameDetailHero({
  name,
  loading,
  backdrop,
  poster,
  logoUrl,
  wrapLogo,
  metadata,
  facts = [],
  backAction,
  actions,
  releaseDetails,
}: GameDetailHeroProps) {
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const logo = logoUrl && failedLogo !== logoUrl && (
    <img
      className="romd-detail-logo"
      src={logoUrl}
      alt=""
      onError={() => setFailedLogo(logoUrl)}
    />
  );
  return (
    <ConsumerPresentation>
      <section
        className="romd-detail-hero"
        data-loading={loading || undefined}
        data-has-backdrop={loading || Boolean(backdrop) || undefined}
        aria-label={loading ? undefined : `${name} overview`}
      >
        {backdrop && <div className="romd-detail-backdrop">{backdrop}</div>}
        {!loading && <div className="romd-detail-shade" />}
        {backAction && <div className="romd-detail-back">{backAction}</div>}
        <div
          className={
            loading ? 'romd-detail-identity romd-loading-placeholder' : 'romd-detail-identity'
          }
          aria-hidden={loading || undefined}
        >
          {poster && <div className="romd-detail-poster">{poster}</div>}
          <Stack
            gap="lg"
            className="romd-detail-copy"
          >
            {loading ? (
              <div className="romd-detail-logo">
                <Skeleton
                  height="100%"
                  radius="md"
                />
              </div>
            ) : (
              <Title
                order={1}
                className="romd-hero"
                aria-label={name}
              >
                {logo ? (wrapLogo ? wrapLogo(logo) : logo) : name}
              </Title>
            )}
            {loading ? (
              <GameMetadataSkeleton />
            ) : (
              (metadata ??
              (facts.some(Boolean) && (
                <Text className="romd-metadata">{facts.filter(Boolean).join(' · ')}</Text>
              )))
            )}
            {actions && <div className="romd-detail-actions">{actions}</div>}
            {releaseDetails && <Text className="romd-metadata">{releaseDetails}</Text>}
          </Stack>
        </div>
      </section>
    </ConsumerPresentation>
  );
}

export function GameDetailHeroSkeleton(props: Pick<GameDetailHeroProps, 'backAction' | 'actions'>) {
  return (
    <GameDetailHero
      loading
      {...props}
    />
  );
}
