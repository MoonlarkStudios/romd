import {
  Accordion,
  Alert,
  Button,
  Divider,
  Group,
  MultiSelect,
  Radio,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import type { Library, LibraryConfiguration, RatingBoard } from '@romd/admin-api-client';
import { type ReactNode, useEffect, useState } from 'react';
import { useDraft } from '../../components/Administration/DraftGuard';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useDats } from '../../hooks/api/useDats';
import {
  useCatalogFilterFacets,
  useLibraries,
  useUpdateLibrary,
} from '../../hooks/api/useLibraryManagement';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import { CollectionSources } from './CollectionSources';
import classes from './Libraries.module.css';
import { LibraryDiscSets } from './LibraryDiscSets';
import { LibrarySource, requiresSource } from './LibrarySource';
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
  layout,
  onPreview,
}: {
  library: Library;
  onPreview?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  layout?: (
    editor: ReactNode,
    configuration: LibraryConfiguration,
    override: GameOverride,
    saving: boolean,
  ) => ReactNode;
  section: 'games' | 'settings';
}) {
  const [form, setForm] = useState(() => toFormState(library));
  const [saved, setSaved] = useState(() => JSON.stringify(toFormState(library)));
  const update = useUpdateLibrary();
  const platforms = usePlatforms();
  const dats = useDats();
  const facets = useCatalogFilterFacets();
  const summaries = useLibraries(
    section === 'games' && form.titleSelectionMode === 'Collections' && !library.collectionIds,
  );
  const shelves =
    library.collectionIds ?? summaries.data?.find((item) => item.id === library.id)?.collectionIds;
  const needsLibrary = section === 'games' && requiresSource(form);
  const dirty = saved !== JSON.stringify(form);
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
  const editor = (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (needsLibrary || update.isPending || !dirty) return;
        const preview =
          (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'preview';
        try {
          await update.mutateAsync({
            libraryId: library.id,
            request: {
              name: section === 'settings' ? form.name.trim() : library.name,
              configuration:
                section === 'games' || !library.configuration
                  ? toConfiguration(form)
                  : {
                      ...library.configuration,
                    },
              isDefault: section === 'settings' ? form.isDefault : library.isDefault,
            },
          });
          setSaved(JSON.stringify(form));
          if (preview) onPreview?.();
        } catch {
          /* Mutation error is displayed beside the save action. */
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
        {section === 'games' && (
          <>
            <Title
              order={2}
              className={classes.sectionHeading}
            >
              Game selection
            </Title>
            <Radio.Group
              aria-label="Select games by"
              value={form.titleSelectionMode}
              onChange={(value) => {
                if (value === 'Rules' || value === 'IncludeOnly' || value === 'Collections')
                  set('titleSelectionMode', value);
              }}
            >
              <div className={classes.selectionModes}>
                {(
                  [
                    [
                      'Rules',
                      'Select with rules',
                    ],
                    [
                      'IncludeOnly',
                      'Handpick games',
                    ],
                    [
                      'Collections',
                      'Build from collections',
                    ],
                  ] as const
                ).map(([value, label]) => (
                  <Radio.Card
                    key={value}
                    value={value}
                    className={classes.selectionCard}
                  >
                    <Radio.Indicator size="xs" />
                    <Text
                      size="sm"
                      fw={600}
                    >
                      {label}
                    </Text>
                  </Radio.Card>
                ))}
              </div>
            </Radio.Group>
            {form.titleSelectionMode === 'Collections' && (
              <>
                <CollectionSources
                  value={form.sourceCollectionIds}
                  shelves={shelves}
                  onChange={(ids) => set('sourceCollectionIds', ids)}
                />
                {(form.allowedGenres.length > 0 || form.allowedSystemKeys.length > 0) && (
                  <Alert color="yellow">
                    Saving in this mode clears system and genre filters. Check the results before
                    saving.
                  </Alert>
                )}
                {library.configuration?.titleSelectionMode === 'IncludeOnly' &&
                  form.includeTitleIds.length > 0 && (
                    <Alert title="Your handpicks stay included">
                      {form.includeTitleIds.length} games will remain individual additions even if
                      they leave these collections.
                      <Button
                        type="button"
                        variant="subtle"
                        size="compact-sm"
                        onClick={() => set('includeTitleIds', [])}
                      >
                        Start from collections only
                      </Button>
                    </Alert>
                  )}
              </>
            )}
            {form.titleSelectionMode !== 'Collections' &&
              (library.configuration?.sourceCollectionIds?.length ?? 0) > 0 && (
                <Alert color="yellow">
                  Saving stops using these collections for games. Existing shelves stay in place.
                  Check the results before saving.
                </Alert>
              )}
            <Divider label="Optional library limit" />
            <LibrarySource
              currentId={library.id}
              limitCollections={form.titleSelectionMode === 'Collections'}
              value={form}
              onChange={(settings) =>
                setForm((current) => ({
                  ...current,
                  ...settings,
                }))
              }
            />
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
            ) : form.titleSelectionMode === 'Collections' ? (
              <Stack gap="sm">
                <TitleOverridePicker
                  label="Include specific games"
                  description="Keep these games even when they leave a collection. Library limits still apply."
                  localFirst
                  value={form.includeTitleIds}
                  excludeIds={form.excludeTitleIds}
                  onChange={(value) => set('includeTitleIds', value)}
                />
                <TitleOverridePicker
                  label="Exclude specific games"
                  description="Hide a game here even if several collections supply it."
                  localFirst
                  value={form.excludeTitleIds}
                  excludeIds={form.includeTitleIds}
                  onChange={(value) => set('excludeTitleIds', value)}
                />
              </Stack>
            ) : (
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
            )}
          </>
        )}
        {section === 'games' && (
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
        {section === 'games' && (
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
        {update.isError && <Alert color="red">{update.error.message}</Alert>}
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
                ? 'You have unsaved changes.'
                : 'All changes saved.'}
          </Text>
          <Group>
            <Button
              variant="subtle"
              disabled={!dirty || update.isPending}
              onClick={() => {
                setForm(toFormState(library));
                setSaved(JSON.stringify(toFormState(library)));
              }}
            >
              Reset
            </Button>
            <Button
              {...workspaceActionProps}
              type="submit"
              disabled={needsLibrary || !dirty || !form.name.trim()}
              loading={update.isPending}
            >
              Save changes
            </Button>
            {onPreview && (
              <Button
                {...workspaceActionProps}
                variant="light"
                type="submit"
                value="preview"
                disabled={needsLibrary || !dirty || !form.name.trim() || update.isPending}
              >
                Save and preview
              </Button>
            )}
          </Group>
        </Group>
      </Stack>
    </form>
  );
  return layout ? layout(editor, toConfiguration(form), override, update.isPending) : editor;
}
