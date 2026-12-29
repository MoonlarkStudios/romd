import { Box, Text } from '@mantine/core';
import type {
  ConsumerCollectionTitle,
  ConsumerTitleCard,
  RecentlyPlayedTitle,
} from '@romd/consumer-api-client';
import { PosterItem } from '@romd/consumer-ui';
import '@romd/consumer-ui/styles.css';
import type { ReactNode } from 'react';
import { TitleLink } from '../navigation/TitleLink';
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
  return (
    <PosterItem
      title={title}
      caption={caption}
      showSystem={showSystem}
      renderPoster={(props) => (
        <ArtworkImage
          artwork={title.artwork}
          {...props}
        />
      )}
      renderLink={(content) => (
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
          className={caption === 'shelf' ? 'romd-shelf-cover' : undefined}
          style={{
            display: 'block',
            color: 'inherit',
            textDecoration: 'none',
          }}
        >
          {content}
        </Box>
      )}
    >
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
    </PosterItem>
  );
}
