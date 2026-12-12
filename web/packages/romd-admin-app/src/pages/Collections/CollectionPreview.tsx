import { Alert, Badge, Button, Group, Loader, Select, Stack, Text, Title } from '@mantine/core';
import type { Library } from '@romd/admin-api-client';
import { Link, useSearchParams } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import type { CollectionDetailView as CollectionDetail } from '../../hooks/api/useCollectionManagement';
import { useLibraryPreview } from '../../hooks/api/useLibraryExperience';
import { useLibrary, useLibraryTitleVisibility } from '../../hooks/api/useLibraryManagement';
import { GameVisibility } from '../Libraries/GameVisibility';
import { awaitsFirstPublication, needsLibraryRefresh } from '../Libraries/libraryRefresh';
import { useCollectionPlacements } from './CollectionAudiences';
import classes from './Collections.module.css';

export function CollectionPreview({ collection }: { collection: CollectionDetail }) {
  const placements = useCollectionPlacements(collection.id);
  const [params, setParams] = useSearchParams();
  const selected = params.get('library');
  const audience = selected
    ? placements.data?.find((p) => p.libraryId === selected)
    : placements.data?.[0];
  const library = useLibrary(audience?.libraryId ?? null);
  return (
    <Stack gap="lg">
      <Group
        justify="space-between"
        align="flex-start"
      >
        <Title
          order={2}
          className={classes.sectionHeading}
        >
          Collection preview
        </Title>
        {audience && (
          <Select
            label="Library"
            value={audience.libraryId}
            onChange={(id) => {
              if (!id) return;
              const next = new URLSearchParams(params);
              next.set('library', id);
              setParams(next, {
                replace: true,
                preventScrollReset: true,
              });
            }}
            allowDeselect={false}
            data={(placements.data ?? []).map((p) => ({
              value: p.libraryId,
              label: p.name,
            }))}
          />
        )}
      </Group>
      {placements.isError ? (
        <Alert color="red">
          Could not load attached audiences.{' '}
          <Button
            variant="subtle"
            onClick={() => placements.refetch()}
          >
            Retry
          </Button>
        </Alert>
      ) : placements.isPending ? (
        <Loader size="sm" />
      ) : !audience && selected && placements.data?.length ? (
        <Alert color="yellow">
          This library is no longer attached to the collection.{' '}
          <Button
            variant="subtle"
            component={Link}
            to="?tab=preview"
          >
            Choose another library
          </Button>
        </Alert>
      ) : !audience ? (
        <div className={classes.panel}>
          <Text c="dimmed">Attach this collection to a library to preview it.</Text>
          <Button
            component={Link}
            to="?tab=audiences"
            variant="light"
            mt="md"
            {...workspaceActionProps}
          >
            Go to Audiences
          </Button>
        </div>
      ) : library.isError ? (
        <Alert color="red">
          Could not load the audience’s policy.{' '}
          <Button
            variant="subtle"
            onClick={() => library.refetch()}
          >
            Retry
          </Button>
        </Alert>
      ) : !library.data ? (
        <Loader size="sm" />
      ) : awaitsFirstPublication(library.data) ? (
        <Alert color="yellow">
          This audience’s library has not been published yet.{' '}
          <Text
            component={Link}
            to={`/libraries/${audience.libraryId}`}
          >
            Publish the library
          </Text>{' '}
          to preview what its members will see.
        </Alert>
      ) : library.data.configurationState !== 'Valid' ? (
        <Alert color="yellow">
          This library’s policy needs attention.{' '}
          <Text
            component={Link}
            to={`/libraries/${audience.libraryId}?tab=games`}
          >
            Review game rules
          </Text>
        </Alert>
      ) : (
        <>
          {needsLibraryRefresh(library.data) && (
            <Text
              size="sm"
              c="dimmed"
            >
              This preview shows the published library. Pending changes appear after publication.
            </Text>
          )}
          <AudienceGames
            key={audience.libraryId}
            collection={collection}
            library={library.data}
          />
        </>
      )}
    </Stack>
  );
}

function AudienceGames({
  collection,
  library,
}: {
  collection: CollectionDetail;
  library: Library;
}) {
  const preview = useLibraryPreview(library.id, collection.id);
  const [params, setParams] = useSearchParams();
  const inspect = params.get('inspect');
  const items = preview.data?.pages.flatMap((p) => p.items) ?? [];
  const chosen = collection.items.find((t) => t.titleId === inspect);
  const visibility = useLibraryTitleVisibility(library.id, chosen?.titleId ?? null);
  return (
    <>
      <div className={classes.panel}>
        <Group
          justify="space-between"
          mb="lg"
        >
          <Title
            order={3}
            className={classes.sectionHeading}
          >
            {collection.name}
          </Title>
          <Badge color="teal">{library.name}</Badge>
        </Group>
        {preview.isError ? (
          <Alert color="red">
            Could not load preview.{' '}
            <Button
              variant="subtle"
              onClick={() => preview.refetch()}
            >
              Retry
            </Button>
          </Alert>
        ) : preview.isPending ? (
          <Loader size="sm" />
        ) : items.length === 0 ? (
          <Text c="dimmed">
            No owned games in this collection are visible to {library.name}. Investigate a game
            below to see how the library rules apply.
          </Text>
        ) : (
          <section
            className={classes.previewGrid}
            aria-label="Published games"
          >
            {items.map((game) => (
              <div key={game.id}>
                <GameCover
                  className={classes.previewArt}
                  url={game.coverUrl}
                  iconSize={32}
                />
                <Text
                  fw={600}
                  size="sm"
                  mt="sm"
                >
                  {game.name}
                </Text>
                <Text
                  size="xs"
                  c="dimmed"
                >
                  {game.platformName}
                </Text>
              </div>
            ))}
          </section>
        )}
        {preview.hasNextPage && (
          <Button
            variant="light"
            mt="lg"
            loading={preview.isFetchingNextPage}
            onClick={() => preview.fetchNextPage()}
          >
            More visible games
          </Button>
        )}
      </div>
      <div className={classes.panel}>
        <Stack gap="md">
          <Title
            order={3}
            className={classes.sectionHeading}
          >
            Game visibility
          </Title>
          <Select
            label="Investigate a game"
            placeholder="Choose a collection game"
            searchable
            clearable
            clearButtonProps={{
              'aria-label': 'Clear game',
              'aria-hidden': false,
              tabIndex: 0,
            }}
            value={chosen?.titleId ?? null}
            onChange={(id) => {
              const next = new URLSearchParams(params);
              next.set('library', library.id);
              if (id) next.set('inspect', id);
              else next.delete('inspect');
              setParams(next, {
                replace: true,
                preventScrollReset: true,
              });
            }}
            data={collection.items.map((t) => ({
              value: t.titleId,
              label: t.titleName,
            }))}
          />
          {inspect && !chosen && (
            <Text
              size="sm"
              c="dimmed"
            >
              This game is no longer in the collection.
            </Text>
          )}
          {chosen && (
            <>
              <GameVisibility
                visibility={visibility}
                collection
              />
              <Button
                component={Link}
                to={`/libraries/${library.id}?tab=games`}
                variant="subtle"
                w="fit-content"
                {...workspaceActionProps}
              >
                Review library policy
              </Button>
            </>
          )}
        </Stack>
      </div>
    </>
  );
}
