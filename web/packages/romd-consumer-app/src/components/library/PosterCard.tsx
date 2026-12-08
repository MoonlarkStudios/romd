import { Box, Text } from '@mantine/core';
import type {
  ConsumerCollectionTitle,
  ConsumerTitleCard,
  RecentlyPlayedTitle,
} from '@romd/consumer-api-client';
import { GamePosterSurface } from '@romd/consumer-ui';
import '@romd/consumer-ui/styles.css';
import { IconPlayerPlayFilled } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useBrowserPlaybackAvailability } from '../../hooks/useBrowserPlaybackCapability';
import { useTitleCardArtwork } from '../navigation/TitleCardTransition';
import { TitleLink } from '../navigation/TitleLink';
import { ArtworkFallback } from './ArtworkFallback';
import { ArtworkImage } from './ArtworkImage';

type PosterTitle = ConsumerTitleCard | ConsumerCollectionTitle | RecentlyPlayedTitle;

interface PosterCardProps {
  title: PosterTitle;
  matchedName?: string | null;
  showPlayAction?: boolean;
  playLaterAction?: ReactNode;
  showTitle?: boolean;
  variant?: 'default' | 'shelf' | 'browse';
}

export function PosterCard({
  title,
  matchedName,
  showPlayAction = true,
  playLaterAction,
  showTitle = false,
  variant = 'default',
}: PosterCardProps) {
  const defaultReleaseId = title.defaultReleaseId ?? null;
  const playback = useBrowserPlaybackAvailability(title.system.key);
  const shelf = variant === 'shelf';
  const browse = variant === 'browse';
  const showCaption = browse || showTitle || Boolean(matchedName);
  const cardArtwork = useTitleCardArtwork();

  return (
    <Box className="romd-poster">
      <Box
        component={TitleLink}
        to={`/titles/${title.id}`}
        cardLinkRole="cover"
        aria-label={title.name}
        aria-description={browse ? title.system.name : undefined}
        className={shelf ? 'romd-shelf-cover' : undefined}
        style={{
          display: shelf ? 'grid' : 'block',
          color: 'inherit',
          textDecoration: 'none',
        }}
      >
        <GamePosterSurface>
          <ArtworkImage
            artwork={title.artwork}
            fullImagePosition={browse ? 'center bottom' : shelf ? 'center' : undefined}
            {...cardArtwork}
            style={{
              aspectRatio: 'var(--romd-poster-aspect)',
            }}
            fallback={<ArtworkFallback name={title.name} />}
            missingArtworkLabel={
              shelf || showCaption ? null : (
                <Text
                  className="romd-card-title romd-poster-fallback-name"
                  lineClamp={4}
                  title={title.name}
                >
                  {title.name}
                </Text>
              )
            }
          />
        </GamePosterSurface>
        {shelf && (
          <Text
            className="romd-body romd-shelf-name"
            aria-hidden
          >
            {title.name}
          </Text>
        )}
        {!shelf && showCaption && (
          <Text
            className={browse ? 'romd-card-title' : 'romd-metadata romd-poster-caption'}
            mt={browse ? 'xs' : undefined}
            lineClamp={browse ? 2 : 1}
            title={title.name}
          >
            {title.name}
          </Text>
        )}
        {browse && (
          <Text
            className="romd-metadata"
            c="dimmed"
            lineClamp={1}
            title={title.system.name}
          >
            {title.system.compactLabel}
          </Text>
        )}
      </Box>
      {matchedName && (
        <Text
          className="romd-metadata"
          c="dimmed"
          mx={browse ? undefined : 'xs'}
          lineClamp={2}
          title={matchedName}
        >
          Matched as {matchedName}
        </Text>
      )}

      {playLaterAction && <Box className="romd-poster-play-later">{playLaterAction}</Box>}

      {showPlayAction && defaultReleaseId && playback.available && (
        <Box
          className="romd-poster-play"
          component={TitleLink}
          to={`/titles/${title.id}/releases/${defaultReleaseId}/play`}
          aria-label={`Play ${title.name}`}
          style={{
            position: 'absolute',
            inset: 0,
            margin: 'auto',
            width: 52,
            height: 52,
            borderRadius: '50%',
            display: 'grid',
            placeItems: 'center',
            color: 'var(--romd-on-accent)',
            background: 'var(--romd-accent)',
            boxShadow: '0 10px 30px -8px var(--romd-accent-glow)',
          }}
        >
          <IconPlayerPlayFilled size={22} />
        </Box>
      )}
    </Box>
  );
}
