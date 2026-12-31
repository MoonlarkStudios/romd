import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  NativeSelect,
  Radio,
  Select,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import type { Library } from '@romd/admin-api-client';
import { IconArrowRight, IconPlus, IconSearch } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { CurationHelp } from '../../components/Workspace/CurationHelp';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useCreateLibrary, useLibraries } from '../../hooks/api/useLibraryManagement';
import { BundlePicker } from './BundlePicker';
import { CollectionSources } from './CollectionSources';
import classes from './Libraries.module.css';
import { TitleOverridePicker, toConfiguration, toFormState } from './libraryForm';
import { libraryDirectory } from './libraryNavigation';
import {
  allTitlesLibraryConfiguration,
  type MaxMinimumAgeValue,
  maxMinimumAgeOptions,
  type UnknownMetadataPolicyValue,
  unknownMetadataPolicyOptions,
} from './libraryOptions';
import { publicationStatus } from './libraryRefresh';

function emptyBuilder(ids: string[] = []): ReturnType<typeof toFormState> {
  return {
    ...toFormState(null),
    titleSelectionMode: 'Builder' as const,
    sourceCollectionIds: ids,
  };
}

function sourceSummary(library: Library) {
  const config = library.configuration;
  if (!config) return 'Review library settings';
  if (config.titleSelectionMode === 'IncludeOnly') return 'Handpicked games';
  if (config.titleSelectionMode !== 'Builder') {
    const broad =
      config.includeUntrackedTitles &&
      !config.sourceLibraryId &&
      !config.allowedSystemKeys?.length &&
      !config.allowedGenres?.length &&
      !library.excludedCount &&
      config.contentRatingPolicy?.maxMinimumAge == null &&
      config.contentRatingPolicy?.allowRefusedClassification &&
      config.contentRatingPolicy.unknownRatingPolicy === 'Allow';
    return broad ? 'All Titles' : 'Selected by rules';
  }
  const direct = config.sourceCollectionIds?.length ?? 0;
  const bundles = config.bundles?.length ?? 0;
  return (
    [
      config.includeAllTrackedGames && 'All tracked games',
      bundles && `${bundles} ${bundles === 1 ? 'bundle' : 'bundles'}`,
      direct && `${direct} direct ${direct === 1 ? 'collection' : 'collections'}`,
      library.handpickedCount && `${library.handpickedCount.toLocaleString()} handpicked`,
      (config.includeMatchingGames || config.sourceLibraryId || config.libraryInputs?.length) &&
        'Existing filters',
    ]
      .filter(Boolean)
      .join(' · ') || (library.catalogRuleCount ? 'Automatic selection' : 'No game sources')
  );
}

export function Libraries() {
  const libraries = useLibraries(true, true);
  const create = useCreateLibrary();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { inspect, origin, originLabel, status, search, workspaceSearch } =
    libraryDirectory(params);
  const filter = (q: string, publication: string) => {
    const next = new URLSearchParams(params);
    if (q) next.set('q', q);
    else next.delete('q');
    if (publication) next.set('status', publication);
    else next.delete('status');
    setParams(next, {
      replace: true,
      preventScrollReset: true,
    });
  };
  const { state } = useLocation();
  const [sourceIds] = useState<string[]>(() => {
    const selected: unknown = state?.buildFromCollections;
    return Array.isArray(selected)
      ? [
          ...new Set(selected.filter((id): id is string => typeof id === 'string')),
        ].slice(0, 500)
      : [];
  });
  const [opened, setOpened] = useState(sourceIds.length > 0);
  const [name, setName] = useState('');
  const [form, setForm] = useState(() => emptyBuilder(sourceIds));
  const [start, setStart] = useState(sourceIds.length > 0 ? 'collections' : 'empty');
  const all = start === 'all';
  const selecting = start === 'collections';
  const distinctCollections = new Set([
    ...form.sourceCollectionIds,
    ...form.bundles.flatMap((bundle) => bundle.collectionIds),
  ]).size;
  const incomplete =
    selecting &&
    (distinctCollections === 0 || distinctCollections > 500 || form.bundles.length > 100);
  const filtered = (libraries.data ?? []).filter((library) => {
    if (!library.name.toLowerCase().includes(search.toLowerCase())) return false;
    const state = publicationStatus(library);
    if (status === 'unpublished') return state === 'Draft' || state === 'Unpublished changes';
    if (status === 'invalid') return state === 'Needs attention';
    return true;
  });
  return (
    <div className={classes.page}>
      <div className={classes.hero}>
        <Group
          justify="space-between"
          align="flex-start"
          gap="xl"
        >
          <Group gap="xs">
            <Title
              order={1}
              className={classes.heading}
            >
              Libraries
            </Title>
            <CurationHelp concept="Libraries" />
          </Group>
          <Button
            {...workspaceActionProps}
            leftSection={<IconPlus size={18} />}
            onClick={() => {
              setName('');
              setForm(emptyBuilder());
              setStart('empty');
              create.reset();
              setOpened(true);
            }}
          >
            New library
          </Button>
        </Group>
      </div>
      {inspect && (
        <Group
          justify="space-between"
          mb="md"
        >
          <Text
            size="sm"
            fw={550}
          >
            Choose a library to inspect this game.
          </Text>
          {origin && (
            <Button
              component={Link}
              to={origin}
              variant="subtle"
              size="compact-sm"
            >
              {originLabel}
            </Button>
          )}
        </Group>
      )}
      <Group
        justify="space-between"
        mb="md"
      >
        <Text
          size="sm"
          c="dimmed"
        >
          {libraries.isSuccess
            ? `${filtered.length} ${filtered.length === 1 ? 'library' : 'libraries'}`
            : 'Libraries'}
        </Text>
        <Group
          gap="xs"
          maw="100%"
        >
          <NativeSelect
            maw="100%"
            aria-label="Publication status"
            value={status}
            onChange={(event) => filter(search, event.currentTarget.value)}
            data={[
              {
                value: '',
                label: 'All libraries',
              },
              {
                value: 'unpublished',
                label: 'Drafts and unpublished changes',
              },
              {
                value: 'invalid',
                label: 'Invalid library rules',
              },
            ]}
          />
          <TextInput
            aria-label="Search libraries"
            placeholder="Find a library"
            leftSection={<IconSearch size={16} />}
            value={search}
            onChange={(e) => filter(e.currentTarget.value, status)}
            w={250}
            maw="100%"
          />
        </Group>
      </Group>
      {libraries.isError ? (
        <Alert
          color="red"
          title="Libraries could not be loaded"
        >
          <Button
            variant="subtle"
            onClick={() => libraries.refetch()}
          >
            Try again
          </Button>
        </Alert>
      ) : libraries.isLoading ? (
        <Stack gap="sm">
          {[
            1,
            2,
            3,
          ].map((i) => (
            <Skeleton
              key={i}
              h={88}
              radius="md"
            />
          ))}
        </Stack>
      ) : filtered.length === 0 ? (
        <div className={classes.empty}>
          <Title order={3}>{search || status ? 'No matching libraries' : 'No libraries yet'}</Title>
          {(search || status) && (
            <Button
              variant="subtle"
              onClick={() => filter('', '')}
            >
              Clear filters
            </Button>
          )}
        </div>
      ) : (
        <ul className={classes.libraryList}>
          {filtered.map((library) => (
            <li key={library.id}>
              <Link
                to={`/libraries/${library.id}${workspaceSearch}`}
                className={classes.libraryRow}
              >
                <div>
                  <Group gap="sm">
                    <Text
                      fw={650}
                      size="sm"
                    >
                      {library.name}
                    </Text>
                    {library.isDefault && (
                      <Badge
                        color="gray"
                        variant="light"
                      >
                        Default library
                      </Badge>
                    )}
                    {publicationStatus(library) && (
                      <Badge
                        color={library.configurationState !== 'Valid' ? 'red' : 'yellow'}
                        variant="light"
                      >
                        {publicationStatus(library)}
                      </Badge>
                    )}
                  </Group>
                  <Text
                    c="dimmed"
                    size="sm"
                    mt={4}
                  >
                    {sourceSummary(library)}
                    {!!library.catalogRuleCount &&
                      ` · ${library.catalogRuleCount} ongoing ${library.catalogRuleCount === 1 ? 'filter' : 'filters'}`}
                  </Text>
                </div>
                <Text
                  size="sm"
                  className={classes.rowPolicy}
                >
                  {!library.configuration
                    ? 'Review rating policy'
                    : library.configuration.contentRatingPolicy?.maxMinimumAge == null
                      ? 'No rating-age ceiling'
                      : `Rating age up to ${library.configuration.contentRatingPolicy.maxMinimumAge}`}
                </Text>
                <Stack gap={2}>
                  <Text size="sm">
                    {library.publishedGameCount != null
                      ? `${library.publishedGameCount.toLocaleString()} owned ${library.publishedGameCount === 1 ? 'game' : 'games'} · ${library.itemCount.toLocaleString()} ${library.itemCount === 1 ? 'release' : 'releases'}`
                      : 'Not published'}
                  </Text>
                  <Text
                    size="xs"
                    c="dimmed"
                  >
                    {library.collectionIds == null
                      ? 'Shelves unavailable'
                      : `${library.collectionIds.length} ${library.collectionIds.length === 1 ? 'shelf' : 'shelves'}`}
                  </Text>
                </Stack>
                <IconArrowRight
                  size={18}
                  aria-hidden="true"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Modal
        opened={opened}
        onClose={() => {
          if (!create.isPending) setOpened(false);
        }}
        title="New library"
        xOffset="var(--mantine-spacing-sm)"
        styles={{
          content: {
            minWidth: 0,
          },
        }}
        size="lg"
        radius="lg"
        centered
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (incomplete || !name.trim() || create.isPending) return;
            const library = await create
              .mutateAsync({
                name: name.trim(),
                configuration: all
                  ? allTitlesLibraryConfiguration
                  : toConfiguration({
                      ...form,
                      sourceCollectionIds: selecting ? form.sourceCollectionIds : [],
                      bundles: selecting ? form.bundles : [],
                      includeAllTrackedGames: start === 'tracked',
                      includeTitleIds: start === 'empty' ? form.includeTitleIds : [],
                    }),
              })
              .catch(() => null);
            if (library) navigate(`/libraries/${library.id}?tab=sources`);
          }}
        >
          <Stack>
            <TextInput
              label="Library name"
              autoFocus
              required
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            <Radio.Group
              label="Starting point"
              value={start}
              onChange={(value) => {
                setStart(value);
                if (value === 'all' && !name.trim()) setName('All Titles');
                else if (all && name === 'All Titles') setName('');
              }}
            >
              <Stack
                gap="sm"
                mt="xs"
              >
                <Radio
                  value="empty"
                  label="Empty library"
                  description="Start from scratch. Handpick a game now or add sources later."
                />
                <Radio
                  value="collections"
                  label="Choose collections and bundles"
                  description="Follow shared selections with local audience limits and shelf display."
                />
                <Radio
                  value="tracked"
                  label="All tracked games"
                  description="Include the games you track now and in the future."
                />
                <Radio
                  value="all"
                  label="All Titles"
                  description="Include owned titles across all systems, even untracked and unrated games."
                />
              </Stack>
            </Radio.Group>
            {all ? (
              <Alert color="yellow">
                All Titles allows every content rating, including refused classifications.
              </Alert>
            ) : (
              <>
                {selecting && (
                  <>
                    <BundlePicker
                      bundles={form.bundles}
                      onChange={(bundles) =>
                        setForm((current) => ({
                          ...current,
                          bundles,
                        }))
                      }
                    />
                    <CollectionSources
                      value={form.sourceCollectionIds}
                      bundles={form.bundles}
                      onChange={(sourceCollectionIds) =>
                        setForm((current) => ({
                          ...current,
                          sourceCollectionIds,
                        }))
                      }
                    />
                    <Text
                      role="status"
                      size="sm"
                      c={incomplete && distinctCollections > 0 ? 'orange' : 'dimmed'}
                    >
                      {incomplete
                        ? distinctCollections
                          ? 'Choose up to 500 distinct collections and 100 bundles.'
                          : 'Choose at least one collection or bundle.'
                        : `${distinctCollections} distinct ${distinctCollections === 1 ? 'collection' : 'collections'} · Overlapping games count once.`}
                    </Text>
                  </>
                )}
                {start === 'empty' && (
                  <TitleOverridePicker
                    label="Include specific games"
                    description="Optional. Handpicked games still follow tracking and rating limits."
                    value={form.includeTitleIds}
                    localFirst
                    withinPortal={false}
                    onChange={(includeTitleIds) =>
                      setForm((current) => ({
                        ...current,
                        includeTitleIds,
                      }))
                    }
                  />
                )}
                <SimpleGrid
                  cols={{
                    base: 1,
                    sm: 2,
                  }}
                  spacing="sm"
                >
                  <Select
                    label="Maximum content-rating age"
                    data={maxMinimumAgeOptions}
                    comboboxProps={{
                      withinPortal: false,
                    }}
                    value={form.maxMinimumAge}
                    allowDeselect={false}
                    onChange={(value) => {
                      if (value)
                        setForm((current) => ({
                          ...current,
                          maxMinimumAge: value as MaxMinimumAgeValue,
                        }));
                    }}
                  />
                  <Select
                    label="Unrated games"
                    data={unknownMetadataPolicyOptions}
                    comboboxProps={{
                      withinPortal: false,
                    }}
                    value={form.unknownRatingPolicy}
                    allowDeselect={false}
                    onChange={(value) => {
                      if (value)
                        setForm((current) => ({
                          ...current,
                          unknownRatingPolicy: value as UnknownMetadataPolicyValue,
                        }));
                    }}
                  />
                </SimpleGrid>
                <Text
                  size="xs"
                  c="dimmed"
                >
                  Tracked games only. Adjust systems, genres and other limits in Composition before
                  publishing.
                </Text>
              </>
            )}
            {create.isError && <Alert color="red">{create.error.message}</Alert>}
            <Group
              justify="flex-end"
              className={classes.createBar}
            >
              <Button
                variant="subtle"
                color="gray"
                disabled={create.isPending}
                onClick={() => setOpened(false)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                {...workspaceActionProps}
                disabled={incomplete || !name.trim()}
                loading={create.isPending}
              >
                Create draft
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </div>
  );
}
