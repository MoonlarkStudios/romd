import { Box, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { GamePosterSurface } from '../title-detail/GamePosterSurface';
import { ArtworkFallback } from './ArtworkFallback';
import { type PosterProps, ShelfImage } from './ShelfImage';
import type { ShelfGame } from './shelves';

export function PosterItem({
  title,
  caption,
  showSystem = true,
  renderLink,
  renderPoster,
  children,
}: {
  title: ShelfGame;
  caption: 'shelf' | 'below';
  showSystem?: boolean;
  renderLink?: (content: ReactNode) => ReactNode;
  renderPoster?: (props: PosterProps) => ReactNode;
  children?: ReactNode;
}) {
  const shelf = caption === 'shelf';
  const poster = title.artwork?.find((item) => item.role === 'Poster' && item.url);
  const width = poster?.width ?? poster?.originalWidth;
  const height = poster?.height ?? poster?.originalHeight;
  const aspect = width && height && width > 0 && height > 0 ? width / height : undefined;
  const frame = shelf && aspect ? Math.min(1.5, Math.max(0.55, aspect)) : undefined;
  const year = title.releaseDate?.match(/^\d{4}(?=-|$)/)?.[0];
  const posterProps: PosterProps = {
    fullImagePosition: 'center bottom',
    fillGaps: aspect !== undefined && Math.abs(aspect - (frame ?? 2 / 3)) > 0.03,
    style: {
      aspectRatio: 'var(--romd-poster-aspect)',
    },
    fallback: <ArtworkFallback name={title.name} />,
  };
  const content = (
    <>
      <GamePosterSurface>
        {renderPoster ? (
          renderPoster(posterProps)
        ) : (
          <ShelfImage
            game={title}
            {...posterProps}
          />
        )}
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
            title={showSystem ? (title.system?.name ?? title.platformName) : undefined}
          >
            {showSystem && <span>{title.system?.compactLabel ?? title.platformName}</span>}
            {year && <span>{year}</span>}
          </Text>
        )}
      </Box>
    </>
  );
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
      {renderLink ? renderLink(content) : content}
      {children}
    </Box>
  );
}

export function GamesGrid({ games }: { games: readonly ShelfGame[] }) {
  return (
    <ul className="romd-shelf-preview romd-games-grid romd-plain-list">
      {games.map((title) => (
        <PosterItem
          key={title.id}
          title={title}
          caption="below"
        />
      ))}
    </ul>
  );
}
