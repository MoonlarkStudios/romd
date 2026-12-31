import { Alert, Button, Group, Loader, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import type { Library } from '@romd/admin-api-client';
import {
  IconAdjustmentsHorizontal,
  IconBooks,
  IconChevronRight,
  IconListCheck,
  IconPlus,
} from '@tabler/icons-react';
import { useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { useDraftGuard } from '../../components/Administration/DraftGuard';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { BundlePicker } from './BundlePicker';
import classes from './BundlePicker.module.css';
import workspace from './Libraries.module.css';
import type { LibraryFormState } from './libraryForm';
import { SourceCards } from './SourceCards';

function limitsSummary(form: LibraryFormState) {
  return [
    form.maxMinimumAge === 'none' ? 'No age limit' : `Up to age ${form.maxMinimumAge}`,
    form.unknownRatingPolicy === 'NeedsReview'
      ? 'Review unrated'
      : form.unknownRatingPolicy === 'Hide'
        ? 'Hide unrated'
        : 'Allow unrated',
    !form.includeUntrackedTitles && 'Tracked only',
    form.allowedSystemKeys.length > 0 &&
      `${form.allowedSystemKeys.length} ${form.allowedSystemKeys.length === 1 ? 'system' : 'systems'}`,
    form.allowedGenres.length > 0 && form.allowedGenres.join(', '),
    form.excludedDatIds.length > 0 && `${form.excludedDatIds.length} DAT exclusions`,
    form.showMissingGames && 'Includes missing games',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function CollectionSources({
  library,
  form,
  onChange,
  onTab,
  eligible,
}: {
  library: Library;
  form: LibraryFormState;
  onChange: (next: LibraryFormState) => void;
  onTab: (tab: string) => void;
  eligible?: Record<string, number> | null;
}) {
  const query = useCollections();
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const guard = useDraftGuard();
  const requested = params.get('addCollection') || undefined;
  const requestedPicker = params.get('choose') === '1' || !!requested;
  const [open, toggle] = useState(false);
  const byId = new Map(
    query.data?.map((c) => [
      c.id,
      c,
    ]),
  );
  const count =
    form.bundles.length +
    form.sourceCollectionIds.length +
    Number(form.includeAllTitles) +
    Number(form.includeAllTrackedGames);
  const close = () => {
    toggle(false);
    if (requestedPicker) {
      const next = new URLSearchParams(params);
      next.delete('choose');
      next.delete('addCollection');
      guard.navigateWithinEditor(() =>
        setParams(next, {
          state,
          replace: true,
          preventScrollReset: true,
        }),
      );
    }
  };
  return (
    <Stack gap="lg">
      <Stack gap="sm">
        <Group justify="space-between">
          <Title
            order={2}
            className={workspace.sectionHeading}
          >
            Collections
          </Title>
          <Button
            leftSection={<IconPlus size={16} />}
            size="sm"
            disabled={!query.data}
            aria-label={count ? 'Add collections and bundles' : 'Add collections…'}
            onClick={() => toggle(true)}
          >
            {count ? 'Add…' : 'Add collections…'}
          </Button>
        </Group>
        {query.isError ? (
          <Alert color="orange">
            Could not load collections.{' '}
            <Button
              variant="subtle"
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
          </Alert>
        ) : query.isPending ? (
          <Loader
            size="sm"
            aria-label="Loading collections"
          />
        ) : count ? (
          <SourceCards
            byId={byId}
            library={library}
            form={form}
            onChange={onChange}
            eligible={eligible}
          />
        ) : (
          <Text
            c="dimmed"
            size="sm"
          >
            Start with a collection or bundle. Overlapping games count once.
          </Text>
        )}
        {(open || requestedPicker) && query.data && (
          <BundlePicker
            byId={byId}
            form={form}
            library={library}
            initialCollectionId={requested}
            onClose={close}
            onAdd={(next) => {
              close();
              onChange(next);
            }}
          />
        )}
        {(count > 0 || form.shelves.length > 0) && (
          <Group justify="flex-end">
            <Button
              variant="subtle"
              size="compact-sm"
              leftSection={<IconBooks size={16} />}
              onClick={() => onTab('collections')}
            >
              Arrange shelves
            </Button>
          </Group>
        )}
      </Stack>
      <div className={classes.list}>
        {[
          {
            tab: 'limits',
            label: 'Audience limits',
            description: limitsSummary(form),
            icon: IconAdjustmentsHorizontal,
          },
          {
            tab: 'exceptions',
            label: 'Exceptions',
            description:
              library.handpickedCount || library.excludedCount
                ? `${(library.handpickedCount ?? 0).toLocaleString()} allowed · ${(library.excludedCount ?? 0).toLocaleString()} excluded`
                : 'Allow or exclude individual games',
            icon: IconListCheck,
          },
        ].map(({ tab, label, description, icon: Icon }) => (
          <UnstyledButton
            className={classes.link + ' ' + classes.row}
            key={tab}
            onClick={() => onTab(tab)}
          >
            <Icon
              size={20}
              className={classes.icon}
            />
            <span className={classes.description}>
              <Text
                component="span"
                fw={600}
                size="sm"
              >
                {label}
              </Text>
              <Text
                component="span"
                c="dimmed"
                size="xs"
              >
                {description}
              </Text>
            </span>
            <IconChevronRight size={17} />
          </UnstyledButton>
        ))}
      </div>
    </Stack>
  );
}
