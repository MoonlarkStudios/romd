import {
  Alert,
  Anchor,
  Badge,
  Group,
  Radio,
  Select,
  Stack,
  Switch,
  Text,
  Title,
} from '@mantine/core';
import type { Library, LibrarySourceMode } from '@romd/admin-api-client';
import { Link } from 'react-router';
import { useLibraries } from '../../hooks/api/useLibraryManagement';
import classes from './Libraries.module.css';
import { publicationStatus } from './libraryRefresh';

export interface SourceSettings {
  sourceLibraryId: string | null;
  sourceMode: LibrarySourceMode;
  inheritCollections: boolean;
}

export function requiresSource(value: {
  sourceMode?: LibrarySourceMode;
  sourceLibraryId?: string | null;
}) {
  return value.sourceMode === 'LiveRules' && !value.sourceLibraryId;
}

function modeLabel(mode?: LibrarySourceMode) {
  return mode === 'LiveRules' ? 'Live rules' : 'Published games';
}

export function availableSources(
  libraries: Library[],
  currentId?: string,
  mode: LibrarySourceMode = 'Published',
) {
  const byId = new Map(
    libraries.map((library) => [
      library.id,
      library,
    ]),
  );
  return libraries.filter((library) => {
    let edge: LibrarySourceMode | undefined = mode;
    const visited = new Set<string>();
    let candidate: Library | undefined = library;
    while (candidate) {
      if (candidate.id === currentId || visited.has(candidate.id)) return false;
      visited.add(candidate.id);
      // Stop checking eligibility at a snapshot, but keep walking to detect cycles.
      if (edge) {
        if (candidate.configurationState !== 'Valid') return false;
        if (edge === 'Published' && !candidate.lastMaterializedAt) return false;
        edge =
          edge === 'LiveRules' ? (candidate.configuration?.sourceMode ?? 'Published') : undefined;
      }
      const parentId: string | null | undefined = candidate.configuration?.sourceLibraryId;
      candidate = parentId ? byId.get(parentId) : undefined;
      if (parentId && (parentId === currentId || (edge && !candidate))) return false;
    }
    return true;
  });
}

export function LibrarySource({
  currentId,
  value,
  onChange,
  inModal = false,
  limitCollections = false,
}: {
  currentId?: string;
  value: SourceSettings;
  onChange: (value: SourceSettings) => void;
  inModal?: boolean;
  limitCollections?: boolean;
}) {
  const libraries = useLibraries();
  const mode = value.sourceMode;
  const needsLibrary = requiresSource(value);
  const choices = availableSources(libraries.data ?? [], currentId, mode);
  const source = choices.find((l) => l.id === value.sourceLibraryId);
  const unpublished = source && !source.lastMaterializedAt;
  const unavailable = value.sourceLibraryId && !source && !libraries.isPending;
  return (
    <Stack gap="xs">
      <Radio.Group
        label="Source mode"
        description={
          mode === 'LiveRules' ? (
            <>
              Use the source’s saved rules, including unpublished changes.{' '}
              {unpublished && (
                <>Publish {source.name} or choose another source to switch to Published.</>
              )}
            </>
          ) : (
            'Use games from the last publication. Choose Live rules to use an unpublished library.'
          )
        }
        value={mode}
        onChange={(next) => {
          const sourceMode = next === 'LiveRules' ? 'LiveRules' : 'Published';
          onChange({
            ...value,
            sourceMode,
          });
        }}
      >
        <Group
          gap="lg"
          mt="xs"
        >
          <Radio
            value="Published"
            label="Published"
            disabled={!!unpublished}
          />
          <Radio
            value="LiveRules"
            label="Live rules"
          />
        </Group>
      </Radio.Group>
      <Select
        label={limitCollections ? 'Limit to games in' : 'Game source'}
        description={
          limitCollections ? 'The limit also applies to individual additions.' : undefined
        }
        required={needsLibrary}
        placeholder="Choose a source library"
        searchable
        allowDeselect={false}
        comboboxProps={{
          withinPortal: !inModal,
        }}
        disabled={libraries.isPending || libraries.isError}
        error={
          libraries.isError
            ? 'Could not load source libraries.'
            : unavailable
              ? 'Choose another source or return to the catalog.'
              : undefined
        }
        data={[
          {
            value: 'all-catalog',
            label: 'Entire catalog',
          },
          ...choices.map((l) => ({
            value: l.id,
            label: l.lastMaterializedAt ? l.name : `${l.name} (draft)`,
          })),
        ]}
        value={needsLibrary ? null : (value.sourceLibraryId ?? 'all-catalog')}
        onChange={(id) => {
          if (!id) return;
          const sourceLibraryId = id === 'all-catalog' ? null : id;
          onChange({
            sourceLibraryId,
            sourceMode: sourceLibraryId ? mode : 'Published',
            inheritCollections: !!sourceLibraryId && value.inheritCollections,
          });
        }}
      />
      {value.sourceLibraryId && (
        <>
          {source && (
            <Text
              size="sm"
              c="dimmed"
            >
              {mode === 'Published' && (
                <>
                  {source.publishedGameCount?.toLocaleString() ?? '—'} published owned games in{' '}
                  {source.name}.{' '}
                </>
              )}
              Review and publish this library to update game access.
            </Text>
          )}
          <Switch
            label="Inherit collections"
            checked={value.inheritCollections}
            description="Bring in shared shelves when you save. You can hide, reorder or feature them here without changing the source."
            onChange={(event) =>
              onChange({
                ...value,
                inheritCollections: event.currentTarget.checked,
              })
            }
          />
        </>
      )}
    </Stack>
  );
}

export function LibraryRelationships({ library }: { library: Library }) {
  const query = useLibraries();
  const libraries = query.data ?? [];
  const sourceId = library.configuration?.sourceLibraryId;
  const source = libraries.find((l) => l.id === sourceId);
  const children = libraries.filter((l) => l.configuration?.sourceLibraryId === library.id);
  if (query.isError) return <Alert color="yellow">Could not load library relationships.</Alert>;
  if (query.isPending || (!sourceId && !children.length)) return null;
  return (
    <Stack
      className={classes.panel}
      gap="sm"
    >
      {sourceId && (
        <Group gap="xs">
          <Text size="sm">Game source</Text>
          <Anchor
            component={Link}
            to={`/libraries/${sourceId}`}
            size="sm"
          >
            {source?.name ?? 'View source'}
          </Anchor>
          <Badge variant="light">{modeLabel(library.configuration?.sourceMode)}</Badge>
          {library.configuration?.inheritCollections && (
            <Badge variant="light">Inherits collections</Badge>
          )}
        </Group>
      )}
      {children.length > 0 && (
        <>
          <Title
            order={2}
            className={classes.sectionHeading}
          >
            Derived libraries
          </Title>
          <Text
            size="sm"
            c="dimmed"
          >
            Live rules follow saved changes. Published sources follow changes to the published
            games. Each library keeps its current games until you publish it.
          </Text>
          {children.map((child) => (
            <Group
              key={child.id}
              gap="sm"
            >
              <Anchor
                component={Link}
                to={`/libraries/${child.id}`}
                size="sm"
              >
                {child.name}
              </Anchor>
              <Badge variant="light">{modeLabel(child.configuration?.sourceMode)}</Badge>
              {child.publishedGameCount != null && (
                <Text size="sm">
                  {child.publishedGameCount.toLocaleString()} published owned games
                </Text>
              )}
              {publicationStatus(child) && (
                <Badge
                  variant="light"
                  color="yellow"
                >
                  {publicationStatus(child)}
                </Badge>
              )}
            </Group>
          ))}
        </>
      )}
    </Stack>
  );
}
