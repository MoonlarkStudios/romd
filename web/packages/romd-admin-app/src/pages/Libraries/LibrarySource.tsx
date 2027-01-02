import { Alert, Anchor, Badge, Group, Stack, Text, Title } from '@mantine/core';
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

export function LibraryRelationships({ library }: { library: Library }) {
  const query = useLibraries(true, true);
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
