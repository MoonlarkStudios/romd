import {
  Alert,
  Badge,
  Button,
  Group,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import type { LibrarySourcePreview } from '@romd/admin-api-client';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { useLibrarySetup } from '../../hooks/api/useLibraryManagement';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import type { LibraryPicksState } from './useLibraryPicks';

function ExistingSource({ browser, libraryId }: { browser: LibraryPicksState; libraryId: string }) {
  const collections = useCollections();
  const library = useLibrarySetup(libraryId);
  const saved = library.data?.configuration;
  const inUse = new Set([
    ...(saved?.sourceCollectionIds ?? []),
    ...(saved?.requiredCollectionIds ?? []),
    ...(saved?.excludedCollectionIds ?? []),
  ]);
  if (collections.isError || library.isError)
    return (
      <Alert color="red">
        Could not check existing collections.{' '}
        <Button
          variant="subtle"
          size="compact-xs"
          onClick={() => {
            void collections.refetch();
            void library.refetch();
          }}
        >
          Retry
        </Button>
      </Alert>
    );
  return (
    <Select
      label="Collection to compare"
      placeholder="Find a collection"
      searchable
      clearable
      disabled={
        collections.isPending || library.isPending || browser.save.isPending || browser.stale
      }
      value={browser.source?.collectionId || null}
      onChange={browser.setExistingId}
      data={collections.data?.map((c) => ({
        value: c.id,
        label: [
          c.name,
          c.isSystem ? 'System' : collectionBehaviorLabel(c.behavior),
          (c.itemCount ?? 0).toLocaleString(),
          inUse.has(c.id) && 'Already in use',
        ]
          .filter(Boolean)
          .join(' · '),
        disabled: inUse.has(c.id),
      }))}
      nothingFoundMessage="No matching collections"
      limit={25}
    />
  );
}

export function InlineSource({ browser }: { browser: LibraryPicksState }) {
  const { source, selection, reuse } = browser;
  if (!source || !selection) return null;
  const disabled = browser.stale || browser.save.isPending;
  return (
    <Paper
      radius="md"
      withBorder
      p="sm"
      mt="xs"
      component="section"
      aria-label="Collection for ongoing filters"
    >
      <Stack gap="xs">
        <Group
          justify="space-between"
          gap="xs"
        >
          <SegmentedControl
            aria-label="Collection destination"
            size="xs"
            value={reuse ? 'reuse' : 'new'}
            onChange={(v) => browser.setReuse(v === 'reuse')}
            disabled={disabled}
            data={[
              {
                value: 'new',
                label: 'New collection',
              },
              {
                value: 'reuse',
                label: 'Use existing',
              },
            ]}
          />
          <SegmentedControl
            aria-label="Collection behavior"
            size="xs"
            color="teal"
            value={source.behavior}
            onChange={(v) => browser.setSourceBehavior(v === 'Smart' ? 'Smart' : 'Curated')}
            disabled={disabled}
            data={[
              {
                value: 'Smart',
                label: 'Dynamic',
              },
              'Curated',
            ]}
          />
        </Group>
        {reuse ? (
          <ExistingSource
            browser={browser}
            libraryId={selection.targetId}
          />
        ) : (
          <TextInput
            label="Collection name"
            required
            maxLength={200}
            disabled={disabled}
            value={source.name ?? ''}
            onChange={(e) => browser.setSourceName(e.currentTarget.value)}
            error={!source.name?.trim() && 'Name this collection before review.'}
          />
        )}
        <Text
          size="sm"
          c="dimmed"
        >
          {reuse
            ? `Compare this collection with your ${collectionBehaviorLabel(source.behavior)} selection before linking. The existing collection stays as it is.`
            : source.behavior === 'Smart'
              ? 'Dynamic adds and removes matches automatically. Skips stay out.'
              : 'Curated starts with these matches. Future changes wait for your review.'}{' '}
          Individual picks and library limits stay here.
        </Text>
        {browser.edits && (
          <Alert color="orange">
            Finish changes to saved rules separately before linking a collection.
          </Alert>
        )}
      </Stack>
    </Paper>
  );
}

export function hasDifferences(source: LibrarySourcePreview) {
  return (
    !!source.collectionId &&
    (!source.sameBehavior ||
      !source.sameFilters ||
      source.additionalCount > 0 ||
      source.missingCount > 0 ||
      source.differentSkips > 0 ||
      source.pinCount > 0)
  );
}

export function SourceReview({
  source,
  browser,
}: {
  source: LibrarySourcePreview;
  browser: LibraryPicksState;
}) {
  const different = hasDifferences(source);
  const { memberCount, localAddCount, skipCount } = source;
  return (
    <Stack gap="xs">
      <Group
        gap="xs"
        justify="space-between"
      >
        <Text
          fw={650}
          size="lg"
          style={{
            overflowWrap: 'anywhere',
          }}
        >
          {source.name}
        </Text>
        <Badge
          variant="light"
          color={source.behavior === 'Smart' ? 'teal' : 'blue'}
        >
          {collectionBehaviorLabel(source.behavior)}
        </Badge>
      </Group>
      <Text size="sm">
        {source.collectionId && 'Your filters · '}
        {browser.following.map((c) => c.label).join(' or ')}
        {source.collectionId &&
          ` · ${(memberCount - source.additionalCount + source.missingCount).toLocaleString()} selected`}
      </Text>
      <Paper
        withBorder
        radius="md"
        p="sm"
      >
        <Stack gap={4}>
          <Text
            size="sm"
            fw={600}
          >
            {memberCount.toLocaleString()} {memberCount === 1 ? 'game' : 'games'} in collection ·{' '}
            {skipCount.toLocaleString()} skipped
          </Text>
          <Text size="sm">
            {source.behavior === 'Smart'
              ? 'Matches update automatically.'
              : 'Future changes wait for review.'}{' '}
            Library limits apply after collection membership.
          </Text>
          {localAddCount > 0 && (
            <Text
              size="sm"
              fw={600}
            >
              {localAddCount.toLocaleString()} {localAddCount === 1 ? 'handpick' : 'handpicks'}{' '}
              added only to this library
            </Text>
          )}
          {!!browser.removeCount && (
            <Text size="sm">{browser.removeCount.toLocaleString()} local picks removed</Text>
          )}
        </Stack>
      </Paper>
      {source.collectionId && (
        <Alert
          color={different ? 'orange' : 'teal'}
          title={different ? 'This collection differs from your selection' : 'Exact match'}
        >
          {different ? (
            <>
              <Text size="sm">
                {source.additionalCount.toLocaleString()} extra ·{' '}
                {source.missingCount.toLocaleString()} missing · {source.pinCount.toLocaleString()}{' '}
                pinned · {source.differentSkips.toLocaleString()} different skips
              </Text>
              <Text size="sm">
                {source.sameFilters ? 'Same filters' : 'Different filters'} ·{' '}
                {source.sameBehavior
                  ? 'Same behavior'
                  : `${collectionBehaviorLabel(source.behavior)} here, ${collectionBehaviorLabel(browser.source?.behavior)} requested`}
              </Text>
            </>
          ) : (
            'Membership, filters, pins, skips and update behavior match. '
          )}
          The existing collection keeps its games and rules.
        </Alert>
      )}
      <Text
        size="sm"
        c="dimmed"
      >
        {source.collectionId
          ? 'Link to Draft.'
          : 'Create a reusable collection and link it to Draft.'}{' '}
        Shelf display and Live access stay the same.
      </Text>
    </Stack>
  );
}
