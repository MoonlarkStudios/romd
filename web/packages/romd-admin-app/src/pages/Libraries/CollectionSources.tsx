import { Alert, Button, Group, Loader, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import type { Library } from '@romd/admin-api-client';
import {
  IconAdjustmentsHorizontal,
  IconBooks,
  IconChevronRight,
  IconListCheck,
  IconPlus,
} from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { useDraftGuard } from '../../components/Administration/DraftGuard';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { BundlePicker } from './BundlePicker';
import classes from './BundlePicker.module.css';
import { InlineShelves, shelfFilter } from './InlineShelves';
import workspace from './Libraries.module.css';
import type { LibraryFormState } from './libraryForm';
import { SourceCards } from './SourceCards';
import { useShelfPlacement } from './shelfPlacement';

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
  disabled = false,
}: {
  library: Library;
  disabled?: boolean;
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
  // The fieldset is disabled during autosave. Keep keyboard users on the
  // same action after adding or starring a shelf unless they moved focus.
  const restoreFocus = useRef<HTMLButtonElement | null>(null);
  function savePlacement(next: LibraryFormState) {
    const active = document.activeElement;
    restoreFocus.current =
      active instanceof HTMLButtonElement && active.matches('[data-shelf-action]') ? active : null;
    onChange(next);
  }
  useEffect(() => {
    if (disabled) return;
    const button = restoreFocus.current;
    restoreFocus.current = null;
    if (button?.isConnected && document.activeElement === document.body)
      button.focus({
        preventScroll: true,
      });
  }, [
    disabled,
  ]);
  const placement = useShelfPlacement(
    form,
    byId,
    disabled || !query.data,
    savePlacement,
    () => {
      if (!params.has('placements')) return;
      const next = new URLSearchParams(params);
      next.delete('placements');
      guard.navigateWithinEditor(() =>
        setParams(next, {
          state,
          replace: true,
          preventScrollReset: true,
        }),
      );
    },
    shelfFilter(params) !== 'all',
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
    <div className={classes.workbench}>
      <div className={classes.composition}>
        <Stack
          gap="sm"
          className={classes.collections}
        >
          <Group justify="space-between">
            <Title
              order={2}
              className={workspace.sectionHeading}
            >
              Collections
            </Title>
            <Group gap="xs">
              {(count > 3 || form.bundles.length > 0) && (
                <Button
                  variant="subtle"
                  className={classes.jump}
                  size="compact-sm"
                  leftSection={<IconBooks size={16} />}
                  onClick={() => {
                    const panel = document.getElementById('library-shelves');
                    panel?.focus({
                      preventScroll: true,
                    });
                    panel?.scrollIntoView?.({
                      block: 'start',
                    });
                  }}
                >
                  Shelves
                </Button>
              )}
              <Button
                leftSection={<IconPlus size={16} />}
                size="sm"
                disabled={!query.data}
                aria-label={count ? 'Add collections and bundles' : 'Add collections…'}
                onClick={() => toggle(true)}
              >
                Add<span className={classes.addLabel}>&nbsp;collections</span>
              </Button>
            </Group>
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
              placement={placement}
              byId={byId}
              library={library}
              form={form}
              onChange={onChange}
              eligible={eligible}
            />
          ) : (
            <Text
              className={classes.placeholder}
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
        </Stack>
        <InlineShelves
          placement={placement}
          libraryId={library.id}
          form={form}
          byId={byId}
          eligible={eligible}
          disabled={disabled || !query.data}
          onChange={savePlacement}
        />
        <div className={`${classes.list} ${classes.preferences}`}>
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
              className={`${classes.link} ${classes.row}`}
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
      </div>
    </div>
  );
}
