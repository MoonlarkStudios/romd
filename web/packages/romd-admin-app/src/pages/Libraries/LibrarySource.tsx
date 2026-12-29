import { Alert, Anchor, Badge, Group, Select, Stack, Switch, Text, Title } from '@mantine/core';
import type { Library } from '@romd/admin-api-client';
import { Link } from 'react-router';
import { useLibraries } from '../../hooks/api/useLibraryManagement';
import classes from './Libraries.module.css';
import { publicationStatus } from './libraryRefresh';

export interface SourceSettings {
  sourceLibraryId: string | null;
  inheritCollections: boolean;
}

export function availableSources(libraries: Library[], currentId?: string) {
  const byId = new Map(
    libraries.map((library) => [
      library.id,
      library,
    ]),
  );
  return libraries.filter((library) => {
    if (!library.lastMaterializedAt || library.configurationState !== 'Valid') return false;
    const visited = new Set<string>();
    let candidate: Library | undefined = library;
    while (candidate) {
      if (candidate.id === currentId || visited.has(candidate.id)) return false;
      visited.add(candidate.id);
      const parentId: string | null | undefined = candidate.configuration?.sourceLibraryId;
      candidate = parentId ? byId.get(parentId) : undefined;
    }
    return true;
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
  const choices = availableSources(libraries.data ?? [], currentId);
  const source = choices.find((l) => l.id === value.sourceLibraryId);
  const unavailable = value.sourceLibraryId && !source && !libraries.isPending;
  return (
    <Stack gap="xs">
      <Select
        label="Game source"
        description="Use the entire catalog or start from another library’s last publication."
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
              ? 'Choose a published library or return to the catalog.'
              : undefined
        }
        data={[
          {
            value: 'all-catalog',
            label: 'Entire catalog',
          },
          ...choices.map((l) => ({
            value: l.id,
            label: l.name,
          })),
        ]}
        value={value.sourceLibraryId ?? 'all-catalog'}
        onChange={(id) => {
          if (!id) return;
          const sourceLibraryId = id === 'all-catalog' ? null : id;
          onChange({
            sourceLibraryId,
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
              {source.publishedGameCount?.toLocaleString() ?? '—'} published games in {source.name}.{' '}
              Review and publish this library separately when its source changes.
            </Text>
          )}
          <Switch
            label="Inherit collections"
            checked={value.inheritCollections}
            description="Bring in shared shelves when you save. You can hide, reorder or feature them here without changing the source."
            onChange={(event) =>
              onChange({
                sourceLibraryId: value.sourceLibraryId,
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
            Publishing a different game selection flags these libraries for review. Each keeps its
            current games until you publish it.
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
              {child.publishedGameCount != null && (
                <Text size="sm">{child.publishedGameCount.toLocaleString()} published games</Text>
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
