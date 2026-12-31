import {
  Accordion,
  Alert,
  Button,
  Divider,
  Group,
  MultiSelect,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import type {
  Library,
  LibraryConfiguration,
  LibraryEvaluation,
  RatingBoard,
} from '@romd/admin-api-client';
import { IconPlus } from '@tabler/icons-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { useDraft } from '../../components/Administration/DraftGuard';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useDats } from '../../hooks/api/useDats';
import {
  ApiClientError,
  useCatalogFilterFacets,
  useLibraries,
  useUpdateLibrary,
} from '../../hooks/api/useLibraryManagement';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import { HandpickConversion } from './HandpickConversion';
import classes from './Libraries.module.css';
import { hasInclusions, LibraryBuilder } from './LibraryBuilder';
import { LibraryDiscSets } from './LibraryDiscSets';
import { requiresSource } from './LibrarySource';
import { LocalChoices } from './LocalChoices';
import { TitleOverridePicker, toConfiguration, toFormState } from './libraryForm';
import {
  type MaxMinimumAgeValue,
  maxMinimumAgeOptions,
  titleSelectionModeOptions,
  type UnknownMetadataPolicyValue,
  unknownMetadataPolicyOptions,
} from './libraryOptions';

export type GameOverride = (id: string, action: 'Automatic' | 'Include' | 'Exclude') => void;

export function LibraryRules({
  library,
  section,
  onDirtyChange,
  onAddGames,
  layout,
  onPreview,
  onReload,
  evaluation,
}: {
  evaluation?: LibraryEvaluation;
  onReload?: () => void;
  library: Library;
  onAddGames?: (scope: 'Available' | 'Picked') => void;
  onPreview?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  layout?: (
    editor: ReactNode,
    configuration: LibraryConfiguration,
    override: GameOverride,
    saving: boolean,
  ) => ReactNode;
  section: 'games' | 'settings' | 'sources' | 'limits';
}) {
  const formId = useId();
  const compact = section === 'sources' || section === 'limits';
  const [revision, setRevision] = useState(library.revision);
  const [preserve, setPreserve] = useState(false);
  const [needsRecheck, setNeedsRecheck] = useState(false);
  function clearConversion() {
    setPreserve(false);
    setNeedsRecheck(false);
  }
  const [form, setForm] = useState(() => toFormState(library));
  const [saved, setSaved] = useState(() => JSON.stringify(toFormState(library)));
  const update = useUpdateLibrary();
  const platforms = usePlatforms();
  const dats = useDats();
  const facets = useCatalogFilterFacets();
  const summaries = useLibraries(
    section === 'games' && form.titleSelectionMode === 'Builder' && !library.collectionIds,
    true,
  );
  const shelves =
    library.collectionIds ?? summaries.data?.find((item) => item.id === library.id)?.collectionIds;
  const needsLibrary = section !== 'settings' && requiresSource(form);
  const dirty = saved !== JSON.stringify(form);
  const stale =
    compact &&
    (library.revision !== revision ||
      (update.error instanceof ApiClientError && update.error.status === 412));
  useEffect(() => {
    if (!compact || dirty || revision === library.revision) return;
    const current = toFormState(library);
    setForm(current);
    setSaved(JSON.stringify(current));
    setRevision(library.revision);
  }, [
    compact,
    dirty,
    library,
    revision,
  ]);
  useDraft(
    dirty,
    'Your edits have not been saved. Stay here to finish, or discard them.',
    update.isPending,
  );
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [
    dirty,
    onDirtyChange,
  ]);
  useEffect(
    () => () => onDirtyChange?.(false),
    [
      onDirtyChange,
    ],
  );
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm((current) => ({
      ...current,
      [key]: value,
    }));
  const savedMode = library.configuration?.titleSelectionMode;
  if (savedMode != null && !titleSelectionModeOptions.some((option) => option.value === savedMode))
    return (
      <Alert color="yellow">
        This selection mode requires a newer version of Admin. Refresh before editing.
      </Alert>
    );
  const override: GameOverride = (id, action) => {
    if (update.isPending) return;
    if (preserve) setNeedsRecheck(true);
    setForm((current) => ({
      ...current,
      includeTitleIds: [
        ...current.includeTitleIds.filter((item) => item !== id),
        ...(action === 'Include'
          ? [
              id,
            ]
          : []),
      ],
      excludeTitleIds: [
        ...current.excludeTitleIds.filter((item) => item !== id),
        ...(action === 'Exclude'
          ? [
              id,
            ]
          : []),
      ],
    }));
  };
  const configuration = toConfiguration(form);
  if (compact && savedMode === 'IncludeOnly') {
    configuration.allowedSystemKeys = form.allowedSystemKeys;
    configuration.allowedGenres = form.allowedGenres;
    configuration.unknownGenrePolicy = form.unknownGenrePolicy;
  }
  const empty =
    compact &&
    savedMode === 'Builder' &&
    !hasInclusions(form) &&
    !library.handpickedCount &&
    !library.catalogRuleCount;
  const editor = (
    <form
      id={formId}
      onSubmit={async (e) => {
        e.preventDefault();
        if (stale || needsRecheck || needsLibrary || update.isPending || !dirty) return;
        const preview =
          (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'preview';
        try {
          const result = await update.mutateAsync({
            revision: compact ? (revision ?? undefined) : undefined,
            libraryId: library.id,
            request: {
              name: section === 'settings' ? form.name.trim() : library.name,
              // A details edit must never replay stale source membership or individual choices.
              ...(section === 'settings' && library.configuration
                ? {}
                : {
                    configuration,
                  }),
              ...(preserve
                ? {
                    preserveHandpicks: true,
                  }
                : {}),
              isDefault: section === 'settings' ? form.isDefault : library.isDefault,
            },
          });
          if (compact) setRevision(result.revision);
          setSaved(JSON.stringify(form));
          clearConversion();
          if (preview) onPreview?.();
        } catch (error) {
          if (preserve && error instanceof ApiClientError && error.status === 409) {
            setNeedsRecheck(true);
          }
        }
      }}
    >
      <Stack
        renderRoot={(props) => (
          <fieldset
            {...props}
            disabled={update.isPending}
          />
        )}
        gap="xl"
        miw={0}
        m={0}
        className={classes.panel}
      >
        {library.configuration === null && (
          <Alert color="yellow">
            This library’s saved rules need repair. Saving replaces them with the rules shown here.
          </Alert>
        )}
        {section !== 'settings' && (form.sourceLibraryId || form.libraryInputs.length > 0) && (
          <Alert
            color="orange"
            title="This library uses an older setup"
          >
            Its existing library dependencies stay in place. Rebuild the selection with collections
            or bundles in a new draft before retiring this library.
          </Alert>
        )}
        {section === 'sources' && (
          <>
            {savedMode === 'Builder' ? (
              <LibraryBuilder
                variant="sources"
                dirty={dirty}
                eligible={evaluation?.eligibleByCollection}
                currentId={library.id}
                libraryName={library.name}
                value={form}
                onChange={(patch) =>
                  setForm((v) => ({
                    ...v,
                    ...patch,
                  }))
                }
              />
            ) : (
              <Alert title={savedMode === 'Rules' ? 'Selected by rules' : 'Handpicked library'}>
                {savedMode === 'Rules'
                  ? 'Individual additions can bypass genre limits. '
                  : 'This setup uses individual games. '}
                To add collections, review your current selection and choose Use library builder.
                Your saved setup stays in place until you confirm the change.
                <Group mt="xs">
                  <Button
                    variant="light"
                    component={Link}
                    to="?tab=games"
                  >
                    Review conversion
                  </Button>
                </Group>
              </Alert>
            )}
            <LocalChoices library={library} />
          </>
        )}
        {section === 'limits' && (
          <>
            {savedMode === 'IncludeOnly' ? (
              <Alert>
                Handpicked libraries use tracking and ratings. Open Sources and review conversion to
                add system and genre limits.
              </Alert>
            ) : (
              <LibraryBuilder
                variant="limits"
                currentId={library.id}
                value={form}
                onChange={(patch) =>
                  setForm((v) => ({
                    ...v,
                    ...patch,
                  }))
                }
              />
            )}
            <Switch
              label="Include untracked titles"
              description="Allow untracked games supplied by your sources. All tracked games always follows tracking."
              checked={form.includeUntrackedTitles}
              onChange={(e) => set('includeUntrackedTitles', e.currentTarget.checked)}
            />
          </>
        )}
        {section === 'games' && (
          <>
            <Group justify="space-between">
              <Title
                order={2}
                className={classes.sectionHeading}
              >
                Game selection
              </Title>
              {onAddGames && (
                <Button
                  leftSection={<IconPlus size={16} />}
                  type="button"
                  disabled={dirty}
                  onClick={() => onAddGames('Available')}
                >
                  Add games
                </Button>
              )}
            </Group>
            {!!library.catalogRuleCount && (
              <Text size="sm">
                {library.catalogRuleCount} ongoing{' '}
                {library.catalogRuleCount === 1 ? 'filter' : 'filters'} · Manage filters and
                exceptions in Add games.
              </Text>
            )}
            {dirty && onAddGames && (
              <Text
                size="xs"
                c="dimmed"
              >
                Save or reset your edits before opening the game picker.
              </Text>
            )}
            {form.titleSelectionMode === 'Builder' ? (
              <>
                {savedMode === 'Rules' && (
                  <Alert
                    color="yellow"
                    title="Review changed limits"
                  >
                    Individual additions now follow genre and library limits. Check removed games
                    before saving.
                  </Alert>
                )}
                {savedMode === 'IncludeOnly' && !library.catalogRuleCount && (
                  <HandpickConversion
                    form={form}
                    library={library}
                    key={needsRecheck ? 'recheck' : 'compare'}
                    preserve={preserve && !needsRecheck}
                    apply={(patch, guard) => {
                      update.reset();
                      setPreserve(guard);
                      setNeedsRecheck(false);
                      setForm((current) => ({
                        ...current,
                        ...patch,
                      }));
                    }}
                  />
                )}
                <LibraryBuilder
                  dirty={dirty}
                  currentId={library.id}
                  value={form}
                  shelves={shelves}
                  onChange={(patch) => {
                    if (
                      preserve &&
                      Object.keys(patch).some((key) =>
                        [
                          'libraryInputs',
                          'sourceLibraryId',
                          'sourceMode',
                          'sourceCollectionIds',
                          'bundles',
                          'requiredCollectionIds',
                          'excludedCollectionIds',
                          'includeTitleIds',
                          'excludeTitleIds',
                          'includeMatchingGames',
                          'includeAllTrackedGames',
                          'matchingSystemKeys',
                          'matchingGenres',
                        ].includes(key),
                      )
                    )
                      setNeedsRecheck(true);
                    setForm((current) => ({
                      ...current,
                      ...patch,
                    }));
                  }}
                />
              </>
            ) : (
              <Group justify="space-between">
                <Text size="sm">
                  {form.titleSelectionMode === 'Rules' ? 'Selected by rules' : 'Handpicked games'}
                </Text>
                {form.titleSelectionMode === 'Rules' ? (
                  <Text
                    size="sm"
                    c="dimmed"
                  >
                    To compose collections and bundles, start a new draft in Libraries.
                  </Text>
                ) : (
                  <Button
                    variant="light"
                    type="button"
                    onClick={() =>
                      setForm((current) => ({
                        ...current,
                        titleSelectionMode: 'Builder',
                        includeMatchingGames: false,
                        allowedSystemKeys: [],
                        allowedGenres: [],
                        includeTitleIds: current.includeTitleIds.filter(
                          (id) => !current.excludeTitleIds.includes(id),
                        ),
                      }))
                    }
                  >
                    Use library builder
                  </Button>
                )}
              </Group>
            )}
            <Switch
              label="Include untracked titles"
              description="Leave off to show tracked games only."
              checked={form.includeUntrackedTitles}
              onChange={(e) => set('includeUntrackedTitles', e.currentTarget.checked)}
            />
            {form.titleSelectionMode === 'Rules' ? (
              <>
                <MultiSelect
                  label="Systems"
                  placeholder={form.allowedSystemKeys.length ? undefined : 'All systems'}
                  searchable
                  data={(platforms.data ?? []).map((p) => ({
                    value: p.key,
                    label: p.name,
                  }))}
                  value={form.allowedSystemKeys}
                  onChange={(value) => set('allowedSystemKeys', value)}
                />
                <MultiSelect
                  label="Genres"
                  placeholder={form.allowedGenres.length ? undefined : 'All genres'}
                  searchable
                  data={(facets.data?.genres ?? []).map((g) => ({
                    value: g.value,
                    label: g.value,
                  }))}
                  value={form.allowedGenres}
                  onChange={(value) => set('allowedGenres', value)}
                />
                <Select
                  label="When a genre is unknown"
                  data={unknownMetadataPolicyOptions}
                  value={form.unknownGenrePolicy}
                  allowDeselect={false}
                  onChange={(value) => {
                    if (value) set('unknownGenrePolicy', value as UnknownMetadataPolicyValue);
                  }}
                />
                <Divider />
                <TitleOverridePicker
                  label="Include specific games"
                  description={
                    form.sourceLibraryId
                      ? 'These additions can come from outside the source and bypass genre filters. System, tracking and rating limits still apply.'
                      : 'Bypasses genre filters. System, tracking, and rating limits still apply.'
                  }
                  value={form.includeTitleIds}
                  onChange={(value) => set('includeTitleIds', value)}
                />
                <TitleOverridePicker
                  label="Exclude specific games"
                  localFirst
                  value={form.excludeTitleIds}
                  onChange={(value) => set('excludeTitleIds', value)}
                />
              </>
            ) : form.titleSelectionMode === 'IncludeOnly' && onAddGames ? (
              <Stack gap="xs">
                <Group justify="space-between">
                  <Text
                    size="sm"
                    fw={600}
                  >
                    {form.includeTitleIds.length.toLocaleString()}{' '}
                    {library.catalogRuleCount ? 'handpicked' : 'selected'}
                  </Text>
                  <Button
                    variant="light"
                    type="button"
                    size="compact-sm"
                    disabled={dirty || !form.includeTitleIds.length}
                    onClick={() => onAddGames('Picked')}
                  >
                    Manage picks
                  </Button>
                </Group>
                <Text
                  size="xs"
                  c="dimmed"
                >
                  {form.sourceLibraryId ? 'Picks must also qualify in the source library. ' : ''}
                  Tracking and rating limits still apply.
                </Text>
              </Stack>
            ) : form.titleSelectionMode === 'IncludeOnly' ? (
              <TitleOverridePicker
                label="Handpicked games"
                localFirst
                description={
                  form.sourceLibraryId
                    ? 'Handpicked games must also qualify in the source library. Tracking and rating limits still apply.'
                    : 'Tracking and rating limits still apply.'
                }
                value={form.includeTitleIds}
                onChange={(value) => set('includeTitleIds', value)}
              />
            ) : null}
          </>
        )}
        {(section === 'games' || section === 'limits') && (
          <>
            <div>
              <Title
                order={2}
                className={classes.sectionHeading}
              >
                Content ratings
              </Title>
              <Text
                c="dimmed"
                mt="xs"
              >
                Applies to all games, including shared collections.
              </Text>
            </div>
            <Select
              label="Maximum content-rating age"
              description="The age assigned by rating boards, including ESRB. By default, the strictest available board rating is used."
              data={maxMinimumAgeOptions}
              value={form.maxMinimumAge}
              allowDeselect={false}
              onChange={(v) => {
                if (v) set('maxMinimumAge', v as MaxMinimumAgeValue);
              }}
            />
            <Text
              size="sm"
              c="dimmed"
            >
              ESRB age equivalents: Everyone (0), Everyone 10+ (10), Teen (13), Mature (17), Adults
              Only (18). A ceiling includes lower rated ages too; other boards can affect the
              result.
            </Text>
            <Select
              label="When a game has no rating"
              description="Games held for review stay hidden until their rating or your policy changes."
              data={unknownMetadataPolicyOptions}
              value={form.unknownRatingPolicy}
              allowDeselect={false}
              onChange={(v) => {
                if (v) set('unknownRatingPolicy', v as UnknownMetadataPolicyValue);
              }}
            />
            <Accordion
              variant="separated"
              radius="md"
            >
              <Accordion.Item value="ratings">
                <Accordion.Control>Rating sources and exceptions</Accordion.Control>
                <Accordion.Panel>
                  <Stack>
                    <Select
                      label="How ratings are combined"
                      data={[
                        {
                          value: 'Strictest',
                          label: 'Use the strictest rating',
                        },
                        {
                          value: 'Preferred',
                          label: 'Use the first available preferred board',
                        },
                      ]}
                      value={form.contentRatingBasisSelection}
                      allowDeselect={false}
                      onChange={(v) =>
                        set(
                          'contentRatingBasisSelection',
                          v === 'Preferred' ? 'Preferred' : 'Strictest',
                        )
                      }
                    />
                    {form.contentRatingBasisSelection === 'Preferred' && (
                      <MultiSelect
                        label="Rating board preference"
                        description="Ordered by selection. Remove and select a board again to move it to the end."
                        data={[
                          {
                            value: 'Esrb',
                            label: 'ESRB · North America',
                          },
                          {
                            value: 'Pegi',
                            label: 'PEGI · Europe',
                          },
                          {
                            value: 'Cero',
                            label: 'CERO · Japan',
                          },
                          {
                            value: 'Usk',
                            label: 'USK · Germany',
                          },
                          {
                            value: 'Grac',
                            label: 'GRAC · South Korea',
                          },
                          {
                            value: 'ClassInd',
                            label: 'ClassInd · Brazil',
                          },
                          {
                            value: 'Acb',
                            label: 'ACB · Australia',
                          },
                        ]}
                        value={form.contentRatingBoardPreference}
                        onChange={(v) => set('contentRatingBoardPreference', v as RatingBoard[])}
                      />
                    )}
                    <Text
                      size="sm"
                      c="dimmed"
                    >
                      {form.contentRatingBasisSelection === 'Strictest'
                        ? 'Uses the highest age across available rating boards. Board preference does not affect this mode.'
                        : 'Uses the first available rating in your board order. Games without a usable rating follow your unrated-game policy.'}
                    </Text>
                    <Switch
                      label="Allow refused classifications"
                      checked={form.allowRefusedClassification}
                      onChange={(e) => set('allowRefusedClassification', e.currentTarget.checked)}
                    />
                  </Stack>
                </Accordion.Panel>
              </Accordion.Item>
            </Accordion>
          </>
        )}
        {(section === 'games' || section === 'limits') && (
          <>
            <Switch
              label="Include missing games"
              description="Allow games you do not own to appear where the client supports missing games. Collection shelves show owned games."
              checked={form.showMissingGames}
              onChange={(e) => set('showMissingGames', e.currentTarget.checked)}
            />
            <Accordion
              variant="separated"
              radius="md"
            >
              <Accordion.Item value="sources">
                <Accordion.Control>Advanced source exclusions</Accordion.Control>
                <Accordion.Panel>
                  <MultiSelect
                    label="Excluded DAT files"
                    description="Releases available only from these sources are excluded."
                    searchable
                    data={(dats.data ?? []).map((d) => ({
                      value: d.id,
                      label: d.name,
                    }))}
                    value={form.excludedDatIds}
                    onChange={(value) => set('excludedDatIds', value)}
                  />
                </Accordion.Panel>
              </Accordion.Item>
            </Accordion>
            <LibraryDiscSets
              libraryId={library.id}
              value={form.selectedDiscSetIds}
              onChange={(ids) => set('selectedDiscSetIds', ids)}
            />
          </>
        )}
        {section === 'settings' && (
          <>
            <Title
              order={2}
              className={classes.sectionHeading}
            >
              Library details
            </Title>
            <TextInput
              label="Library name"
              required
              maxLength={200}
              value={form.name}
              onChange={(e) => set('name', e.currentTarget.value)}
            />
            <Switch
              label="Default library"
              description="Use this audience when assigning the default library to people. Existing assignments do not change."
              checked={form.isDefault}
              onChange={(e) => set('isDefault', e.currentTarget.checked)}
            />
          </>
        )}
      </Stack>
    </form>
  );
  return (
    <>
      {layout ? layout(editor, configuration, override, update.isPending) : editor}
      <div
        className={classes.workspaceSave}
        data-dirty={dirty || undefined}
      >
        {needsRecheck && (
          <Alert color="orange">
            The selection changed. Compare handpicks again before saving.
            <Button
              variant="subtle"
              size="compact-sm"
              onClick={clearConversion}
            >
              Continue without preserving handpicks
            </Button>
          </Alert>
        )}
        {!empty && dirty && compact && evaluation?.matchingCount === 0 && (
          <Alert color="orange">
            No games qualify under these settings. Check your sources and audience limits before
            saving.
          </Alert>
        )}
        {empty && dirty && (
          <Alert
            color="orange"
            title="No games will be supplied"
          >
            Saving leaves an empty draft. Shelves stay in place and game access changes only on
            publication.
          </Alert>
        )}
        {stale ? (
          <Alert color="orange">
            This draft changed elsewhere. Reload to discard these edits and review the latest setup.{' '}
            <Button
              variant="subtle"
              onClick={onReload}
            >
              Reload saved setup
            </Button>
          </Alert>
        ) : (
          update.isError && <Alert color="red">{update.error.message}</Alert>
        )}
        <Group
          justify="space-between"
          className={classes.saveBar}
        >
          <Text
            size="sm"
            role="status"
            c="dimmed"
          >
            {update.isPending
              ? 'Saving…'
              : dirty
                ? compact && evaluation
                  ? `${evaluation.matchingCount.toLocaleString()} eligible · ${evaluation.addedCount.toLocaleString()} added · ${evaluation.removedCount.toLocaleString()} removed`
                  : 'You have unsaved changes.'
                : compact
                  ? 'Saved to draft. Publish to change game access.'
                  : 'All changes saved.'}
          </Text>
          <Group>
            <Button
              variant="subtle"
              disabled={!dirty || update.isPending}
              onClick={() => {
                clearConversion();
                setForm(toFormState(library));
                setSaved(JSON.stringify(toFormState(library)));
              }}
            >
              Reset
            </Button>
            <Button
              {...workspaceActionProps}
              type="submit"
              form={formId}
              disabled={stale || needsRecheck || needsLibrary || !dirty || !form.name.trim()}
              loading={update.isPending}
            >
              {compact ? 'Save draft' : 'Save changes'}
            </Button>
            {onPreview && (
              <Button
                {...workspaceActionProps}
                variant="light"
                type="submit"
                form={formId}
                value="preview"
                disabled={
                  stale ||
                  needsRecheck ||
                  needsLibrary ||
                  !dirty ||
                  !form.name.trim() ||
                  update.isPending
                }
              >
                Save and preview
              </Button>
            )}
          </Group>
        </Group>
      </div>
    </>
  );
}
