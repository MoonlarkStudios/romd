import {
  Accordion,
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  MultiSelect,
  NativeSelect,
  Select,
  Stack,
  Switch,
  Text,
  Title,
} from '@mantine/core';
import type { LibraryInput, LibrarySourceMode } from '@romd/admin-api-client';
import { IconChevronDown, IconChevronRight, IconX } from '@tabler/icons-react';
import { useState } from 'react';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { useCatalogFilterFacets, useLibraries } from '../../hooks/api/useLibraryManagement';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import { CollectionSources } from './CollectionSources';
import classes from './Libraries.module.css';
import { availableSources } from './LibrarySource';
import { type LibraryFormState, TitleOverridePicker } from './libraryForm';
import { type UnknownMetadataPolicyValue, unknownMetadataPolicyOptions } from './libraryOptions';

type Role = NonNullable<LibraryInput['role']>;
type Fields = {
  value: LibraryFormState;
  onChange: (patch: Partial<LibraryFormState>) => void;
  currentId?: string;
  shelves?: string[] | null;
  inModal?: boolean;
  variant?: 'create' | 'sources' | 'limits';
  dirty?: boolean;
  eligible?: Record<string, number> | null;
  libraryName?: string;
};

export function hasInclusions(form: LibraryFormState) {
  return (
    form.includeAllTrackedGames ||
    form.includeMatchingGames ||
    form.includeTitleIds.length > 0 ||
    form.sourceCollectionIds.length > 0 ||
    form.libraryInputs.some((i) => i.role === 'Include')
  );
}

function LibraryRows({
  value,
  onChange,
  currentId,
  inModal,
  inputRole: role,
}: Fields & {
  inputRole: Role;
}) {
  const libraries = useLibraries(true, true);
  const [mode, setMode] = useState<LibrarySourceMode>('Published');
  const inputs = value.libraryInputs;
  const primary: LibraryInput | undefined =
    role === 'Require' && value.sourceLibraryId
      ? {
          libraryId: value.sourceLibraryId,
          mode: value.sourceMode,
          role,
        }
      : undefined;
  const selected = [
    ...(primary
      ? [
          primary,
        ]
      : []),
    ...inputs.filter((input) => input.role === role),
  ];
  function inherit(input: LibraryInput, checked: boolean) {
    if (input === primary)
      return onChange({
        inheritCollections: checked,
      });
    onChange({
      sourceLibraryId: input.libraryId,
      sourceMode: input.mode ?? 'Published',
      inheritCollections: checked,
      libraryInputs: [
        ...inputs.filter((i) => i !== input),
        ...(primary
          ? [
              primary,
            ]
          : []),
      ],
    });
  }
  const list = libraries.data ?? [];
  const options = availableSources(list, currentId, mode).filter(
    (library) =>
      !(library.id === value.sourceLibraryId && mode === value.sourceMode) &&
      !inputs.some((i) => i.libraryId === library.id && i.mode === mode),
  );
  return (
    <Stack gap="xs">
      {selected.map((input) => {
        const item = list.find((l) => l.id === input.libraryId);
        return (
          <Stack
            key={input.libraryId + input.mode}
            gap={4}
          >
            <Group gap="xs">
              <Text
                size="sm"
                flex={1}
                miw="6rem"
                style={{
                  overflowWrap: 'anywhere',
                }}
              >
                {item?.name ?? (libraries.isPending ? 'Loading…' : 'Unavailable library')}
              </Text>
              <Badge variant="light">
                {input.mode === 'LiveRules' ? 'Live rules' : 'Published'}
              </Badge>
              {item && !item.lastMaterializedAt && (
                <Badge
                  variant="light"
                  color="orange"
                >
                  Draft
                </Badge>
              )}
              <ActionIcon
                variant="subtle"
                color="gray"
                aria-label={`Remove ${item?.name ?? 'library'} (${input.mode === 'LiveRules' ? 'Live rules' : 'Published'}) from ${role}`}
                onClick={() =>
                  onChange(
                    input === primary
                      ? {
                          sourceLibraryId: null,
                          sourceMode: 'Published',
                          inheritCollections: false,
                        }
                      : {
                          libraryInputs: inputs.filter((i) => i !== input),
                        },
                  )
                }
              >
                <IconX size={15} />
              </ActionIcon>
            </Group>
            {role === 'Require' && (
              <Switch
                label={
                  'Inherit shelves from ' +
                  (item?.name ?? 'this library') +
                  (input.mode === 'LiveRules' ? ' (Live rules)' : ' (Published)')
                }
                description="Dynamic shelves update automatically for games people can already access."
                checked={input === primary && value.inheritCollections}
                onChange={(e) => inherit(input, e.currentTarget.checked)}
              />
            )}
          </Stack>
        );
      })}
      <Group
        gap="xs"
        align="flex-end"
      >
        <Select
          label={`${role} library`}
          placeholder="Choose a library"
          searchable
          flex={1}
          miw="10rem"
          value={null}
          disabled={
            libraries.isPending || (inputs.length >= 100 && (role !== 'Require' || !!primary))
          }
          comboboxProps={{
            withinPortal: !inModal,
          }}
          data={options.map((l) => ({
            value: l.id,
            label: l.name + (l.lastMaterializedAt ? '' : ' (draft)'),
          }))}
          nothingFoundMessage={
            mode === 'Published'
              ? 'No matching publications. Choose Live rules for drafts.'
              : 'No matching libraries.'
          }
          onChange={(id) => {
            if (!id) return;
            if (role === 'Require' && !primary) {
              onChange({
                sourceLibraryId: id,
                sourceMode: mode,
                inheritCollections: false,
              });
              return;
            }
            onChange({
              libraryInputs: [
                ...inputs,
                {
                  libraryId: id,
                  mode,
                  role,
                },
              ],
            });
          }}
        />
        <NativeSelect
          label="Read next library from"
          aria-label={`${role} library mode`}
          value={mode}
          data={[
            {
              value: 'Published',
              label: 'Published',
            },
            {
              value: 'LiveRules',
              label: 'Live rules',
            },
          ]}
          onChange={(e) =>
            setMode(e.currentTarget.value === 'LiveRules' ? 'LiveRules' : 'Published')
          }
        />
      </Group>
      {(mode === 'LiveRules' || selected.some((i) => i.mode === 'LiveRules')) && (
        <Text
          size="xs"
          c="dimmed"
        >
          Live rules use saved changes, even before first publication. Review this library again
          after edits.
        </Text>
      )}
      {libraries.isError && (
        <Alert color="red">
          Could not load libraries.{' '}
          <Button
            variant="subtle"
            onClick={() => libraries.refetch()}
          >
            Retry
          </Button>
        </Alert>
      )}
    </Stack>
  );
}

export function LibraryBuilder(props: Fields) {
  const { value: f, onChange: change, inModal, shelves } = props;
  const collections = useCollections(undefined, props.variant !== 'limits');
  const systems = usePlatforms();
  const facets = useCatalogFilterFacets();
  const platforms = (systems.data ?? []).map((p) => ({
    value: p.key,
    label: p.name,
  }));
  const genres = (facets.data?.genres ?? []).map((g) => ({
    value: g.value,
    label: g.value,
  }));
  const portal = {
    withinPortal: !inModal,
  };
  const taken = [
    ...f.sourceCollectionIds,
    ...f.excludedCollectionIds,
    ...f.requiredCollectionIds,
  ];
  const [expanded, setExpanded] = useState<Partial<Record<'Require' | 'Exclude', boolean>>>({});
  function group(role: 'Require' | 'Exclude') {
    const key = role === 'Require' ? 'requiredCollectionIds' : 'excludedCollectionIds';
    const used = f[key];
    const count =
      used.length +
      f.libraryInputs.filter((i) => i.role === role).length +
      (role === 'Exclude' ? f.excludeTitleIds.length : Number(!!f.sourceLibraryId));
    const open = expanded[role] ?? count > 0;
    return (
      <div className={classes.builderGroup}>
        <Button
          variant="subtle"
          leftSection={open ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
          aria-expanded={open}
          onClick={() =>
            setExpanded((prev) => ({
              ...prev,
              [role]: !open,
            }))
          }
        >
          {role === 'Require' ? 'Only keep games in' : 'Exclude games from'}
          {count ? ` · ${count}` : ''}
        </Button>
        {open && (
          <Stack
            gap="sm"
            mt="sm"
          >
            <Text
              size="sm"
              c="dimmed"
            >
              {role === 'Require'
                ? 'Games must belong to every collection and library here. You can inherit shelves from one required library.'
                : 'Any match removes a game, even an individual addition.'}
            </Text>
            {role === 'Require' && !hasInclusions(f) && (
              <Text size="sm">
                Add a source first. A required library only narrows the selection.
              </Text>
            )}
            <MultiSelect
              label={role === 'Require' ? 'Required collections' : 'Excluded collections'}
              searchable
              clearable
              value={used}
              maxValues={500 - taken.length + used.length}
              comboboxProps={portal}
              data={(collections.data ?? [])
                .filter((c) => !taken.includes(c.id) || used.includes(c.id))
                .map((c) => ({
                  value: c.id,
                  label: c.name,
                }))}
              onChange={(ids) =>
                change({
                  [key]: ids,
                })
              }
            />
            <LibraryRows
              {...props}
              inputRole={role}
            />
            {role === 'Exclude' && props.variant !== 'sources' ? (
              <TitleOverridePicker
                label="Exclude specific games"
                value={f.excludeTitleIds}
                excludeIds={f.includeTitleIds}
                localFirst
                withinPortal={!inModal}
                onChange={(ids) =>
                  change({
                    excludeTitleIds: ids,
                  })
                }
              />
            ) : null}
          </Stack>
        )}
      </div>
    );
  }
  const limits = (
    <>
      <div>
        <Title
          order={3}
          className={classes.sectionHeading}
        >
          Audience limits
        </Title>
        <Text
          size="sm"
          c="dimmed"
        >
          {f.titleSelectionMode === 'Rules'
            ? 'Existing individual additions bypass genre and parent library limits.'
            : 'Applies to every source, including individual additions.'}
        </Text>
      </div>
      <MultiSelect
        label="Allowed systems"
        searchable
        clearable
        placeholder="All systems"
        data={platforms}
        value={f.allowedSystemKeys}
        comboboxProps={portal}
        onChange={(ids) =>
          change({
            allowedSystemKeys: ids,
          })
        }
      />
      <MultiSelect
        label="Allowed genres"
        searchable
        clearable
        placeholder="All genres"
        data={genres}
        value={f.allowedGenres}
        comboboxProps={portal}
        onChange={(values) =>
          change({
            allowedGenres: values,
          })
        }
      />
      {!!f.allowedGenres.length && (
        <Select
          label="When a genre is unknown"
          data={unknownMetadataPolicyOptions}
          allowDeselect={false}
          value={f.unknownGenrePolicy}
          comboboxProps={portal}
          onChange={(v) => {
            if (v)
              change({
                unknownGenrePolicy: v as UnknownMetadataPolicyValue,
              });
          }}
        />
      )}
    </>
  );
  if (props.variant === 'limits') return limits;
  const tracked = (
    <Switch
      label="All tracked games"
      checked={f.includeAllTrackedGames}
      description="Add every tracked game to the draft, including games you track later. Audience limits still apply."
      onChange={(e) =>
        change({
          includeAllTrackedGames: e.currentTarget.checked,
        })
      }
    />
  );
  if (props.variant) {
    const advanced = [
      f.requiredCollectionIds.length
        ? `Require ${f.requiredCollectionIds.length} ${f.requiredCollectionIds.length === 1 ? 'collection' : 'collections'}`
        : null,
      f.excludedCollectionIds.length
        ? `Exclude ${f.excludedCollectionIds.length} ${f.excludedCollectionIds.length === 1 ? 'collection' : 'collections'}`
        : null,
      f.sourceLibraryId
        ? `Require parent · ${f.sourceMode === 'LiveRules' ? 'Live rules' : 'Published'}${f.inheritCollections ? ' · Inherit shelves' : ''}`
        : null,
      ...f.libraryInputs.map(
        (i) => `${i.role} library · ${i.mode === 'LiveRules' ? 'Live rules' : 'Published'}`,
      ),
    ].filter(Boolean);
    return (
      <Stack gap="md">
        <div>
          <Title
            order={2}
            className={classes.sectionHeading}
          >
            Game sources
          </Title>
          <Text
            size="sm"
            c="dimmed"
            mt={4}
          >
            Combine collections here. Overlapping games count once. Manage games and rules in each
            collection.
          </Text>
        </div>
        <CollectionSources
          value={f.sourceCollectionIds}
          libraryId={props.currentId}
          libraryName={props.libraryName}
          dirty={props.dirty}
          inheriting={f.inheritCollections}
          eligible={props.eligible}
          unavailable={[
            ...f.requiredCollectionIds,
            ...f.excludedCollectionIds,
          ]}
          onChange={(ids) =>
            change({
              sourceCollectionIds: ids,
            })
          }
        />
        {tracked}
        {props.variant === 'create' && (
          <>
            {' '}
            <TitleOverridePicker
              label="Include specific games"
              value={f.includeTitleIds}
              excludeIds={f.excludeTitleIds}
              withinPortal={!inModal}
              localFirst
              onChange={(ids) =>
                change({
                  includeTitleIds: ids,
                })
              }
            />
          </>
        )}
        <Accordion variant="separated">
          <Accordion.Item value="advanced">
            <Accordion.Control>
              Advanced sources
              {advanced.length > 0 && (
                <Text
                  component="span"
                  display="block"
                  size="xs"
                  c="dimmed"
                >
                  {advanced.join(' • ')}
                </Text>
              )}
            </Accordion.Control>
            <Accordion.Panel>
              <Stack gap="sm">
                <LibraryRows
                  {...props}
                  inputRole="Include"
                />
                {group('Require')}
                {group('Exclude')}
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
        {props.variant === 'create' && !hasInclusions(f) && (
          <Text
            size="sm"
            role="status"
          >
            No games selected. Limits alone cannot add games.
          </Text>
        )}
      </Stack>
    );
  }
  return (
    <Stack gap="md">
      <Group
        gap="xs"
        aria-live="polite"
      >
        <Badge variant="light">
          {f.includeUntrackedTitles ? 'Untracked included' : 'Tracked only'}
        </Badge>
        <Badge variant="light">
          {f.maxMinimumAge === 'none' ? 'No age limit' : `Age ${f.maxMinimumAge} and under`}
        </Badge>
        {!f.showMissingGames && <Badge variant="light">Owned only</Badge>}
      </Group>
      <div>
        <Title
          order={3}
          className={classes.sectionHeading}
        >
          Include games from
        </Title>
        <Text
          size="sm"
          c="dimmed"
        >
          Any match qualifies for consideration. Overlapping titles count once.
        </Text>
      </div>
      <CollectionSources
        value={f.sourceCollectionIds}
        shelves={shelves}
        unavailable={[
          ...f.requiredCollectionIds,
          ...f.excludedCollectionIds,
        ]}
        onChange={(ids) =>
          change({
            sourceCollectionIds: ids,
          })
        }
      />
      <LibraryRows
        {...props}
        inputRole="Include"
      />
      <TitleOverridePicker
        label="Include specific games"
        value={f.includeTitleIds}
        excludeIds={f.excludeTitleIds}
        withinPortal={!inModal}
        localFirst
        onChange={(ids) =>
          change({
            includeTitleIds: ids,
          })
        }
      />
      {tracked}
      <Switch
        label="Include matching games"
        checked={f.includeMatchingGames}
        description="Add games automatically when they match both filters."
        onChange={(e) =>
          change({
            includeMatchingGames: e.currentTarget.checked,
          })
        }
      />
      {f.includeMatchingGames && (
        <Stack gap="xs">
          <MultiSelect
            data={platforms}
            label="Matching systems"
            placeholder="Any system"
            value={f.matchingSystemKeys}
            searchable
            clearable
            comboboxProps={portal}
            onChange={(keys) =>
              change({
                matchingSystemKeys: keys,
              })
            }
          />
          <MultiSelect
            data={genres}
            label="Matching genres"
            placeholder="Any genre"
            value={f.matchingGenres}
            searchable
            clearable
            comboboxProps={portal}
            onChange={(values) =>
              change({
                matchingGenres: values,
              })
            }
          />
          {!f.matchingSystemKeys.length && !f.matchingGenres.length && (
            <Alert color="yellow">
              This rule includes the entire catalog before limits. Other additions cannot expand it.
            </Alert>
          )}
        </Stack>
      )}
      {!hasInclusions(f) && (
        <Text
          size="sm"
          role="status"
        >
          No games selected. Limits alone cannot add games.
        </Text>
      )}
      {group('Require')}
      {group('Exclude')}
      {limits}
    </Stack>
  );
}
