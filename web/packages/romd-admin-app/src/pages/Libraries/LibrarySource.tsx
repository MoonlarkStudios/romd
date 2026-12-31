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
  const done = new Map<string, boolean>();
  return libraries.filter((library) => {
    const visited = new Set<string>();
    function visit(id: string, edge?: LibrarySourceMode): boolean {
      if (id === currentId || visited.has(id)) return false;
      const key = JSON.stringify([
        id,
        edge,
      ]);
      const cached = done.get(key);
      if (cached !== undefined) return cached;
      const node = byId.get(id);
      if (!node) return !edge;
      if (
        edge &&
        (node.configurationState !== 'Valid' || (edge === 'Published' && !node.lastMaterializedAt))
      )
        return false;
      visited.add(id);
      const policy = node.configuration;
      const next = (mode?: LibrarySourceMode) =>
        edge === 'LiveRules' ? (mode ?? 'Published') : undefined;
      const valid =
        (!policy?.sourceLibraryId || visit(policy.sourceLibraryId, next(policy.sourceMode))) &&
        (policy?.libraryInputs ?? []).every((input) => visit(input.libraryId, next(input.mode)));
      visited.delete(id);
      done.set(key, valid);
      return valid;
    }
    return visit(library.id, mode);
  });
}

export function LibrarySource({
  currentId,
  value,
  onChange,
  inModal = false,
}: {
  currentId?: string;
  value: SourceSettings;
  onChange: (value: SourceSettings) => void;
  inModal?: boolean;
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
        label="Game source"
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
            label="Inherit shelves"
            checked={value.inheritCollections}
            description="Bring in shared shelves when you save. Dynamic shelves update automatically for games people can already access. You can hide, reorder or feature shelves here."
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
  const children = libraries.filter(
    (l) =>
      l.configuration?.sourceLibraryId === library.id ||
      l.configuration?.libraryInputs?.some((input) => input.libraryId === library.id),
  );
  const inputs = library.configuration?.libraryInputs ?? [];
  if (query.isError) return <Alert color="yellow">Could not load library relationships.</Alert>;
  if (query.isPending || (!sourceId && !children.length && !inputs.length)) return null;
  return (
    <Stack
      className={classes.panel}
      gap="sm"
    >
      {inputs.map((input) => (
        <Group
          key={input.libraryId + input.mode}
          gap="xs"
        >
          <Text size="sm">
            {input.role === 'Require'
              ? 'Requires'
              : input.role === 'Exclude'
                ? 'Excludes'
                : 'Includes'}
          </Text>
          <Anchor
            component={Link}
            to={`/libraries/${input.libraryId}`}
          >
            {libraries.find((l) => l.id === input.libraryId)?.name ?? 'View library'}
          </Anchor>
          <Badge variant="light">{modeLabel(input.mode)}</Badge>
        </Group>
      ))}
      {sourceId && (
        <Group gap="xs">
          <Text size="sm">
            {library.configuration?.titleSelectionMode === 'Builder' ? 'Requires' : 'Game source'}
          </Text>
          <Anchor
            component={Link}
            to={`/libraries/${sourceId}`}
            size="sm"
          >
            {source?.name ?? 'View source'}
          </Anchor>
          <Badge variant="light">{modeLabel(library.configuration?.sourceMode)}</Badge>
          {library.configuration?.inheritCollections && (
            <Badge variant="light">Inherits shelves</Badge>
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
              {child.configuration?.sourceLibraryId === library.id && (
                <Badge variant="light">{modeLabel(child.configuration.sourceMode)}</Badge>
              )}
              {child.configuration?.libraryInputs
                ?.filter((input) => input.libraryId === library.id)
                .map((input) => (
                  <Badge
                    key={input.mode}
                    variant="light"
                  >
                    {modeLabel(input.mode)}
                  </Badge>
                ))}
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
