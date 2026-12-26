import { Box, SimpleGrid, Skeleton } from '@mantine/core';
import { TextSkeleton } from '@romd/consumer-ui';

const SKELETON_PLACEHOLDERS = [
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  10,
  11,
  12,
];

/** A grid of poster placeholders laid out like the library grids. */
export function PosterGridSkeleton({
  showSystem = true,
  className = '',
}: {
  showSystem?: boolean;
  className?: string;
}) {
  return (
    <SimpleGrid
      cols={{
        base: 2,
        xs: 3,
        md: 4,
        xl: 6,
      }}
      spacing="lg"
      className={`romd-loading-placeholder ${className}`}
      aria-hidden
    >
      {SKELETON_PLACEHOLDERS.map((placeholder) => (
        <Box key={placeholder}>
          <Skeleton
            radius="lg"
            style={{
              aspectRatio: 'var(--romd-poster-aspect)',
            }}
          />
          <Box className="romd-poster-caption">
            <TextSkeleton
              typeRole="romd-card-title"
              width="70%"
            />
            {showSystem && (
              <TextSkeleton
                typeRole="romd-metadata"
                width="45%"
              />
            )}
          </Box>
        </Box>
      ))}
    </SimpleGrid>
  );
}
