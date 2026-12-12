import { Anchor, Button, Group, Skeleton, Stack, Text } from '@mantine/core';
import { IconChevronDown, IconChevronUp } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useCatalogCount } from '../../hooks/api/useCatalogSearch';
import { OverviewSection } from './OverviewSection';
import type { useOverview } from './useOverview';

const outcomes = [
  [
    'completed',
    'Completed',
    'successfully enriched',
  ],
  [
    'pending',
    'Pending',
    'pending',
  ],
  [
    'failed',
    'Failed',
    'failed',
  ],
  [
    'notFound',
    'NotFound',
    'unmatched',
  ],
  [
    'lowConfidence',
    'LowConfidence',
    'low confidence',
  ],
] as const;
const gaps = [
  [
    'Poster',
    'Missing dedicated poster',
  ],
  [
    'Backdrop',
    'Missing backdrop',
  ],
  [
    'Logo',
    'Missing logo',
  ],
  [
    'Hero',
    'Missing banner',
  ],
] as const;

// Run exact catalog counts only when requested. Each title can lack several assets.
function ArtworkCount({ status, label }: { status: string; label: string }) {
  const query = useCatalogCount({
    tracked: 'tracked',
    artworkStatus: status,
  });
  if (query.isError)
    return (
      <Button
        variant="subtle"
        size="compact-sm"
        color="red"
        onClick={() => void query.refetch()}
      >
        Retry {label.toLowerCase()} count
      </Button>
    );
  if (query.isPending)
    return (
      <Skeleton
        height={22}
        width={140}
        aria-label={`Counting ${label.toLowerCase()}`}
      />
    );
  return (
    <Anchor
      component={Link}
      size="sm"
      to={`/catalog?view=tracked&artworkStatus=${status}`}
    >
      {label} · {Number(query.data).toLocaleString()}
    </Anchor>
  );
}

export function Quality({
  enrichment,
}: {
  enrichment: ReturnType<typeof useOverview>['enrichment'];
}) {
  const [artwork, setArtwork] = useState(false);
  return (
    <OverviewSection
      title="Metadata and artwork"
      query={enrichment}
      action={
        <Button
          variant="subtle"
          size="compact-sm"
          onClick={() => setArtwork(!artwork)}
          aria-expanded={artwork}
          rightSection={artwork ? <IconChevronUp size={15} /> : <IconChevronDown size={15} />}
        >
          Artwork gaps
        </Button>
      }
    >
      <Stack gap="xs">
        <Text
          size="sm"
          c="dimmed"
        >
          Last enrichment attempt for tracked titles
        </Text>
        <Group gap="lg">
          {outcomes.map(([field, status, label]) => (
            <Anchor
              key={field}
              component={Link}
              size="sm"
              to={`/catalog?view=tracked&enrichmentStatus=${status}`}
            >
              <strong>{Number(enrichment.data?.[field] ?? 0).toLocaleString()}</strong> {label}
            </Anchor>
          ))}
        </Group>
        {artwork && (
          <Group
            gap="lg"
            mt="xs"
          >
            {gaps.map(([status, label]) => (
              <ArtworkCount
                key={status}
                status={status}
                label={label}
              />
            ))}
          </Group>
        )}
      </Stack>
    </OverviewSection>
  );
}
