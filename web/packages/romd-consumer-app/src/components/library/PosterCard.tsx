import { Box, Text } from '@mantine/core';
import type {
  ConsumerCollectionTitle,
  ConsumerTitleCard,
  RecentlyPlayedTitle,
} from '@romd/consumer-api-client';
import { GamePosterSurface } from '@romd/consumer-ui';
import '@romd/consumer-ui/styles.css';
import type { ReactNode } from 'react';
import { TitleLink } from '../navigation/TitleLink';
import { ArtworkFallback } from './ArtworkFallback';
import { ArtworkImage } from './ArtworkImage';

type PosterTitle = ConsumerTitleCard | ConsumerCollectionTitle | RecentlyPlayedTitle;

interface PosterCardProps {
  title: PosterTitle;
  position?: string;
  collectionId?: string;
  /** Shelves follow the box shape. Grids align the captions in uniform columns. */
  caption: 'shelf' | 'below';
  /** Shown below the name in grids; leave it out where every title shares a system. */
  showSystem?: boolean;
  matchedName?: string | null;
  playLaterAction?: ReactNode;
}

export function PosterCard({
  title,
  position,
  collectionId,
  caption,
  showSystem = true,
  matchedName,
  playLaterAction,
}: PosterCardProps) {
  const shelf = caption === 'shelf';
  const poster = title.artwork?.find((item) => item.role === 'Poster' && item.url);
  const width = poster?.width ?? poster?.originalWidth;
  const height = poster?.height ?? poster?.originalHeight;
  const aspect = width && height && width > 0 && height > 0 ? width / height : undefined;
  const frame = shelf && aspect ? Math.min(1.5, Math.max(0.55, aspect)) : undefined;
  const year = title.releaseDate?.match(/^\d{4}(?=-|$)/)?.[0];

  return (
    <Box
      component="li"
      className="romd-poster"
      style={
        frame
          ? {
              '--romd-poster-aspect': frame,
            }
          : undefined
      }
    >
      <Box
        component={TitleLink}
        to={`/titles/${title.id}`}
        cardLinkRole="cover"
        collectionId={collectionId}
        aria-label={title.name}
        data-controller-default
        data-controller-label={title.name}
        data-controller-select="View game"
        data-controller-position={position}
        data-controller-system={title.system.compactLabel}
        aria-description={showSystem ? title.system.name : undefined}
        className={shelf ? 'romd-shelf-cover' : undefined}
        style={{
          display: 'block',
          color: 'inherit',
          textDecoration: 'none',
        }}
      >
        <GamePosterSurface>
          <ArtworkImage
            artwork={title.artwork}
            fullImagePosition="center bottom"
            fillGaps={aspect !== undefined && Math.abs(aspect - (frame ?? 2 / 3)) > 0.03}
            style={{
              aspectRatio: 'var(--romd-poster-aspect)',
            }}
            fallback={<ArtworkFallback name={title.name} />}
          />
        </GamePosterSurface>
        <Box className="romd-poster-caption">
          <Text
            className="romd-card-title"
            lineClamp={shelf ? 1 : 2}
            title={title.name}
          >
            {title.name}
          </Text>
          {(showSystem || year) && (
            <Text
              className="romd-metadata"
              lineClamp={1}
              title={showSystem ? title.system.name : undefined}
            >
              {showSystem && <span>{title.system.compactLabel}</span>}
              {year && <span>{year}</span>}
            </Text>
          )}
        </Box>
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
