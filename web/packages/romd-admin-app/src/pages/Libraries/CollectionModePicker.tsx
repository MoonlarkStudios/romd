import { Checkbox, Radio, Stack, Text } from '@mantine/core';
import type { CatalogSelectionScope } from '@romd/admin-api-client';
import classes from './AddTo.module.css';

export type CollectionMode = 'once' | 'review' | 'dynamic';

// Only offer to widen tracking scope when every other filter is a rule
// candidate. The fresh capture is authoritative for rule eligibility.
export function canUseAllTitles(scope: CatalogSelectionScope) {
  return (
    (scope.tracked === 'tracked' || scope.tracked === 'untracked') &&
    !scope.query &&
    !scope.artworkStatus &&
    !scope.enrichmentStatus &&
    !scope.enrichment?.length &&
    (!scope.releaseReview || scope.releaseReview === 'all') &&
    (!scope.releaseCompleteness || scope.releaseCompleteness === 'all') &&
    (scope.genre?.length ?? 0) <= 200
  );
}

export function CollectionModePicker({
  mode,
  onChange,
  canFollow,
  live,
  scope,
  filter,
  reason,
  expandable,
}: {
  mode: CollectionMode;
  onChange: (mode: CollectionMode) => void;
  canFollow: boolean;
  live: boolean;
  scope: CatalogSelectionScope;
  filter: string;
  reason?: string | null;
  expandable: boolean;
}) {
  const fixed = live
    ? 'Keep these games in selection order. Arrange them anytime.'
    : 'Keep these games in title order. Add or arrange them anytime.';
  if (!canFollow && !expandable)
    return (
      <Stack gap={4}>
        <Text
          size="sm"
          fw={600}
        >
          Curated · Add once
        </Text>
        <Text size="sm">{fixed}</Text>
        <Text
          size="xs"
          c="dimmed"
        >
          {reason ||
            'For a Dynamic collection, choose all matches for a system or genre in Catalog.'}
        </Text>
      </Stack>
    );
  const dynamic = expandable
    ? `${scope.systemKey || scope.genre || scope.localFilesOnly ? 'Use All titles' : 'Include the entire catalog'}, including ${scope.tracked === 'tracked' ? 'untracked' : 'tracked'} games. Games join or leave as matches change. Skips stay in place.`
    : live
      ? scope.systemKey || scope.genre
        ? `Follow ${filter} across the full catalog. Matches update automatically. Exclusions stay in place.`
        : 'Include the entire catalog, even games outside this library. New games join automatically. Exclusions stay in place.'
      : 'New matches join automatically. Games that stop matching leave. Skips stay in place.';
  return (
    <Radio.Group
      label="Collection type"
      value={mode === 'dynamic' ? 'dynamic' : 'once'}
      onChange={(next) => onChange(next === 'dynamic' ? 'dynamic' : 'once')}
    >
      <Stack
        gap="xs"
        mt="xs"
      >
        <div
          className={classes.mode}
          data-selected={mode !== 'dynamic' || undefined}
        >
          <Radio
            value="once"
            label="Curated"
            description={fixed}
          />
          {canFollow && !live && mode !== 'dynamic' && (
            <Checkbox
              className={classes.suggestions}
              size="xs"
              label="Keep this filter for suggestions"
              description="Review future matches before they change the collection."
              checked={mode === 'review'}
              onChange={(e) => onChange(e.currentTarget.checked ? 'review' : 'once')}
            />
          )}
        </div>
        <div
          className={classes.mode}
          data-selected={mode === 'dynamic' || undefined}
        >
          <Radio
            value="dynamic"
            label="Dynamic"
            description={dynamic}
          />
        </div>
      </Stack>
    </Radio.Group>
  );
}
