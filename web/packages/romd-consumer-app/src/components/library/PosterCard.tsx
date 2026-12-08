import { Box, Text } from '@mantine/core';
import type {
  ConsumerCollectionTitle,
  ConsumerTitleCard,
  RecentlyPlayedTitle,
} from '@romd/consumer-api-client';
import { GamePosterSurface } from '@romd/consumer-ui';
import '@romd/consumer-ui/styles.css';
import type { ReactNode } from 'react';
import { useTitleCardArtwork } from '../navigation/TitleCardTransition';
import { TitleLink } from '../navigation/TitleLink';
import { ArtworkFallback } from './ArtworkFallback';
import { ArtworkImage } from './ArtworkImage';

type PosterTitle = ConsumerTitleCard | ConsumerCollectionTitle | RecentlyPlayedTitle;

interface PosterCardProps {
  title: PosterTitle;
  /** Rails reveal the name on hover or focus; grids always show it below the cover. */
  caption: 'reveal' | 'below';
  /** Shown below the name in grids; leave it out where every title shares a system. */
  showSystem?: boolean;
  matchedName?: string | null;
  playLaterAction?: ReactNode;
}

export function PosterCard({
  title,
  caption,
  showSystem = true,
  matchedName,
  playLaterAction,
}: PosterCardProps) {
  const reveal = caption === 'reveal';
  const cardArtwork = useTitleCardArtwork();

  return (
    <Box
      component="li"
      className="romd-poster"
    >
      <Box
        component={TitleLink}
        to={`/titles/${title.id}`}
        cardLinkRole="cover"
        aria-label={title.name}
        aria-description={!reveal && showSystem ? title.system.name : undefined}
        className={reveal ? 'romd-shelf-cover' : undefined}
        style={{
          display: reveal ? 'grid' : 'block',
          color: 'inherit',
          textDecoration: 'none',
        }}
      >
        <GamePosterSurface>
          <ArtworkImage
            artwork={title.artwork}
            fullImagePosition="center bottom"
            {...cardArtwork}
            style={{
              aspectRatio: 'var(--romd-poster-aspect)',
            }}
            fallback={<ArtworkFallback name={title.name} />}
          />
        </GamePosterSurface>
        {reveal ? (
          <Text
            className="romd-body romd-shelf-name"
            aria-hidden
          >
            {title.name}
          </Text>
        ) : (
          <Box className="romd-poster-caption">
            <Text
              className="romd-card-title"
              lineClamp={2}
              title={title.name}
            >
              {title.name}
            </Text>
            {showSystem && (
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
        )}
      </Box>
      {matchedName && (
        <Text
          className="romd-metadata"
          c="dimmed"
          lineClamp={2}
          title={matchedName}
        >
          Matched as {matchedName}
        </Text>
      )}

      {playLaterAction && <Box className="romd-poster-play-later">{playLaterAction}</Box>}
    </Box>
  );
}
