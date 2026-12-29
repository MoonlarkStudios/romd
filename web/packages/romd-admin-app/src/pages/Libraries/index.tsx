import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  MultiSelect,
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
import {
  IconAdjustmentsHorizontal,
  IconArrowRight,
  IconLibrary,
  IconListCheck,
  IconPlus,
  IconSearch,
  IconStack2,
} from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { CurationHelp } from '../../components/Workspace/CurationHelp';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useCreateLibrary, useLibraries } from '../../hooks/api/useLibraryManagement';
import { usePlatforms } from '../../hooks/api/usePlatforms';
import { CollectionSources } from './CollectionSources';
import classes from './Libraries.module.css';
import { LibrarySource, requiresSource, type SourceSettings } from './LibrarySource';
import { TitleOverridePicker } from './libraryForm';
import { libraryDirectory } from './libraryNavigation';
import {
  allTitlesLibraryConfiguration,
  defaultLibraryConfiguration,
  type MaxMinimumAgeValue,
  maxMinimumAgeOptions,
} from './libraryOptions';
import { publicationStatus } from './libraryRefresh';

type LibrarySelection = 'AllTitles' | 'Rules' | 'IncludeOnly' | 'Collections';

export function Libraries() {
  const libraries = useLibraries();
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
  const [sourceIds, setSourceIds] = useState<string[]>(() => {
    const selected: unknown = state?.buildFromCollections;
    return Array.isArray(selected)
      ? [
          ...new Set(selected.filter((id): id is string => typeof id === 'string')),
        ].slice(0, 500)
      : [];
  });
  const [opened, setOpened] = useState(sourceIds.length > 0);
  const [name, setName] = useState('');
  const [ratingAge, setRatingAge] = useState<MaxMinimumAgeValue>('18');
  const [selection, setSelection] = useState<LibrarySelection>(
    sourceIds.length ? 'Collections' : 'Rules',
  );
  const [source, setSource] = useState<SourceSettings>({
    sourceLibraryId: null,
    sourceMode: 'Published',
    inheritCollections: false,
  });
  const needsLibrary = selection !== 'AllTitles' && requiresSource(source);
  const [systems, setSystems] = useState<string[]>([]);
  const [games, setGames] = useState<string[]>([]);
  const platforms = usePlatforms();
  const selectPreset = (value: string) => {
    if (value === 'AllTitles') {
      setSelection('AllTitles');
      if (!name.trim()) setName('All Titles');
    } else if (value === 'Rules' || value === 'IncludeOnly' || value === 'Collections') {
      setSelection(value);
    }
  };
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
              setRatingAge('18');
              setSelection('Rules');
              setSource({
                sourceLibraryId: null,
                sourceMode: 'Published',
                inheritCollections: false,
              });
              setSystems([]);
              setGames([]);
              setSourceIds([]);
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
                    {library.configuration?.titleSelectionMode === 'IncludeOnly'
                      ? 'Handpicked games'
                      : library.configuration?.titleSelectionMode === 'Collections'
                        ? 'Built from ' +
                          (library.configuration.sourceCollectionIds?.length ?? 0) +
                          ' collections'
                        : 'Selected by rules'}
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
                      ? 'Collections unavailable'
                      : `${library.collectionIds.length} ${library.collectionIds.length === 1 ? 'collection' : 'collections'}`}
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
        size="lg"
        radius="lg"
        centered
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (needsLibrary || (selection === 'Collections' && !sourceIds.length)) return;
            const library = await create
              .mutateAsync({
                name: name.trim(),
                configuration:
                  selection === 'AllTitles'
                    ? allTitlesLibraryConfiguration
                    : {
                        ...defaultLibraryConfiguration,
                        ...(source.sourceLibraryId ? source : {}),
                        titleSelectionMode: selection,
                        ...(selection === 'Collections'
                          ? {
                              sourceCollectionIds: sourceIds,
                            }
                          : {}),
                        allowedSystemKeys: selection === 'Rules' ? systems : [],
                        includeTitleIds: selection === 'IncludeOnly' ? games : [],
                        contentRatingPolicy: {
                          ...defaultLibraryConfiguration.contentRatingPolicy,
                          maxMinimumAge: ratingAge === 'none' ? null : Number(ratingAge),
                        },
                      },
              })
              .catch(() => null);
            if (library) navigate(`/libraries/${library.id}?tab=games`);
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
              label="How should games be selected?"
              name="library-selection-mode"
              value={selection}
              onChange={selectPreset}
            >
              <SimpleGrid
                cols={{
                  base: 1,
                  sm: 2,
                }}
                spacing="sm"
                mt="xs"
              >
                <Radio.Card
                  value="AllTitles"
                  className={classes.selectionCard}
                >
                  <Group
                    gap="xs"
                    wrap="nowrap"
                  >
                    <IconLibrary
                      size={18}
                      aria-hidden="true"
                    />
                    <Text
                      size="sm"
                      fw={650}
                    >
                      All Titles
                    </Text>
                    <Radio.Indicator ml="auto" />
                  </Group>
                  <Text
                    c="dimmed"
                    size="xs"
                  >
                    Include owned games across all systems, including untracked and unrated games.
                  </Text>
                </Radio.Card>
                <Radio.Card
                  value="Rules"
                  className={classes.selectionCard}
                >
                  <Group
                    gap="xs"
                    wrap="nowrap"
                  >
                    <IconAdjustmentsHorizontal
                      size={18}
                      aria-hidden="true"
                    />
                    <Text
                      size="sm"
                      fw={650}
                    >
                      Select with rules
                    </Text>
                    <Radio.Indicator ml="auto" />
                  </Group>
                  <Text
                    c="dimmed"
                    size="xs"
                  >
                    Add matching games automatically.
                  </Text>
                </Radio.Card>
                <Radio.Card
                  value="IncludeOnly"
                  className={classes.selectionCard}
                >
                  <Group
                    gap="xs"
                    wrap="nowrap"
                  >
                    <IconListCheck
                      size={18}
                      aria-hidden="true"
                    />
                    <Text
                      size="sm"
                      fw={650}
                    >
                      Handpick games
                    </Text>
                    <Radio.Indicator ml="auto" />
                  </Group>
                  <Text
                    c="dimmed"
                    size="xs"
                  >
                    Include only the games you select.
                  </Text>
                </Radio.Card>
                <Radio.Card
                  value="Collections"
                  className={classes.selectionCard}
                >
                  <Group
                    gap="xs"
                    wrap="nowrap"
                  >
                    <IconStack2
                      size={18}
                      aria-hidden
                    />
                    <Text
                      size="sm"
                      fw={650}
                    >
                      Build from collections
                    </Text>
                    <Radio.Indicator ml="auto" />
                  </Group>
                  <Text
                    c="dimmed"
                    size="xs"
                  >
                    Combine shared selections and review changes before publishing.
                  </Text>
                </Radio.Card>
              </SimpleGrid>
            </Radio.Group>
            {selection === 'Collections' && (
              <CollectionSources
                value={sourceIds}
                onChange={setSourceIds}
              />
            )}
            {selection !== 'AllTitles' && (
              <LibrarySource
                value={source}
                limitCollections={selection === 'Collections'}
                onChange={setSource}
                inModal
              />
            )}
            {selection === 'Rules' ? (
              <MultiSelect
                label="Systems"
                placeholder={systems.length ? undefined : 'All systems'}
                searchable
                clearable
                comboboxProps={{
                  withinPortal: false,
                }}
                value={systems}
                onChange={setSystems}
                data={(platforms.data ?? []).map((platform) => ({
                  value: platform.key,
                  label: platform.name,
                }))}
              />
            ) : (
              selection === 'IncludeOnly' && (
                <TitleOverridePicker
                  label="Find games"
                  description={
                    source.sourceLibraryId
                      ? 'Handpicked games must also qualify in the source library.'
                      : undefined
                  }
                  localFirst
                  withinPortal={false}
                  value={games}
                  onChange={setGames}
                />
              )
            )}
            {selection !== 'AllTitles' && (
              <Select
                label="Maximum content-rating age"
                description="Unrated games are held for review."
                data={maxMinimumAgeOptions}
                comboboxProps={{
                  withinPortal: false,
                }}
                value={ratingAge}
                allowDeselect={false}
                onChange={(value) => {
                  if (value) setRatingAge(value as MaxMinimumAgeValue);
                }}
              />
            )}
            {create.isError && <Alert color="red">{create.error.message}</Alert>}
            <Group justify="flex-end">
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
                disabled={
                  needsLibrary || !name.trim() || (selection === 'Collections' && !sourceIds.length)
                }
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
