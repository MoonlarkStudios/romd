import { Group, Stack, Text, Title } from '@mantine/core';
import type { BundleMember, BundlePreview } from '@romd/admin-api-client';
import classes from './Bundles.module.css';

function Changes({ label, items }: { label: string; items: BundleMember[] }) {
  if (!items.length) return null;
  return (
    <details
      className={classes.change}
      open={items.length <= 6}
    >
      <summary>
        {label} ({items.length})
      </summary>
      <Stack
        mt="xs"
        gap={4}
      >
        {items.map((collection) => (
          <Group
            key={collection.id}
            justify="space-between"
            gap="xs"
          >
            <Text size="sm">{collection.name}</Text>
            <Text
              size="sm"
              c="dimmed"
            >
              {collection.gameCount.toLocaleString()}{' '}
              {collection.gameCount === 1 ? 'game' : 'games'}
            </Text>
          </Group>
        ))}
      </Stack>
    </details>
  );
}

export function BundleReview({
  name,
  count,
  preview,
}: {
  name: string;
  count: number;
  preview: BundlePreview;
}) {
  return (
    <Stack gap="sm">
      <div className={classes.copy}>
        <Title
          order={3}
          className="romd-section-heading"
        >
          {name}
        </Title>
        <Text
          size="sm"
          c="dimmed"
        >
          {count} {count === 1 ? 'collection' : 'collections'} ·{' '}
          {preview.gameCount.toLocaleString()} distinct {preview.gameCount === 1 ? 'game' : 'games'}
        </Text>
      </div>
      <Changes
        label="Added"
        items={preview.added}
      />
      <Changes
        label="Removed"
        items={preview.removed}
      />
      {preview.audiences.length ? (
        <>
          <Text
            fw={600}
            size="sm"
          >
            Changes to library drafts
          </Text>
          {preview.audiences.map((audience) => (
            <section
              className={classes.change}
              aria-label={`${audience.name} draft`}
              key={audience.id}
            >
              <Text
                size="sm"
                fw={600}
              >
                {audience.name}
              </Text>
              <Group gap="sm">
                {audience.draftGains > 0 && (
                  <Text
                    size="sm"
                    c="teal"
                  >
                    +{audience.draftGains.toLocaleString()} added
                  </Text>
                )}
                {audience.draftLosses > 0 && (
                  <Text
                    size="sm"
                    c="orange"
                  >
                    −{audience.draftLosses.toLocaleString()} removed
                  </Text>
                )}
                {!audience.draftLosses && !audience.draftGains && (
                  <Text size="sm">No change to games</Text>
                )}
              </Group>
              {(audience.hidden > 0 || audience.retained > 0) && (
                <Text
                  size="sm"
                  c="dimmed"
                >
                  {audience.retained.toLocaleString()} still included ·{' '}
                  {audience.hidden.toLocaleString()} hidden or unavailable
                </Text>
              )}
              {audience.displayOnly.length > 0 && (
                <Text size="sm">
                  Kept as shelves only · {audience.displayOnly.map((item) => item.name).join(', ')}
                </Text>
              )}
            </section>
          ))}
          <Text
            size="sm"
            c="dimmed"
          >
            Each library publishes separately. Live access and shelf placements stay the same.
          </Text>
        </>
      ) : (
        <Text
          size="sm"
          c="dimmed"
        >
          No library uses this bundle yet. Add it to a library to include these games.
        </Text>
      )}
    </Stack>
  );
}
