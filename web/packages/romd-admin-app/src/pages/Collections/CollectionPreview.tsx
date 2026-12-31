import { Alert, Button, Select, Stack, Text, Title } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { Library } from '@romd/admin-api-client';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { AudiencePreview } from '../../components/AudiencePreview/AudiencePreview';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import {
  type CollectionDetailView as CollectionDetail,
  useCollectionMember,
  useMemberPage,
} from '../../hooks/api/useCollectionManagement';
import { useLibrary, useLibraryTitleVisibility } from '../../hooks/api/useLibraryManagement';
import { GameVisibility, previewGameFacts } from '../Libraries/GameVisibility';
import { needsLibraryRefresh } from '../Libraries/libraryRefresh';
import { useCollectionPlacements } from './CollectionAudiences';
import classes from './Collections.module.css';
import { collectionTab, shelfPreview } from './collectionNavigation';

export function CollectionPreview({ collection }: { collection: CollectionDetail }) {
  const placements = useCollectionPlacements(collection.id);
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const selected = params.get('library');
  const shelves = placements.data?.filter((p) => p.hasShelf || p.publishedShelf) ?? [];
  const audience = selected
    ? shelves.find((p) => p.libraryId === selected)
    : shelves.length === 1
      ? shelves[0]
      : undefined;
  const library = useLibrary(audience?.libraryId ?? null);
  if (placements.isError)
    return (
      <Alert color="red">
        Could not load attached audiences.{' '}
        <Button
          {...workspaceActionProps}
          variant="subtle"
          onClick={() => placements.refetch()}
        >
          Retry
        </Button>
      </Alert>
    );
  if (placements.isPending) return <Text role="status">Loading attached audiences…</Text>;
  if (!shelves.length)
    return (
      <div className={classes.panel}>
        <Text c="dimmed">
          Choose Browsable shelf or Featured on Home in a library to preview this collection.
        </Text>
        <Button
          component={Link}
          to={`?${collectionTab(params, 'audiences')}`}
          state={state}
          variant="light"
          mt="md"
          {...workspaceActionProps}
        >
          Go to Used in
        </Button>
      </div>
    );

  return (
    <Stack gap="lg">
      <Select
        label="Library"
        placeholder="Choose an audience"
        w={{
          base: '100%',
          sm: 300,
        }}
        searchable
        value={audience?.libraryId ?? null}
        onChange={(id) => {
          if (!id || id === audience?.libraryId) return;
          setParams(shelfPreview(params, collection.id, id), {
            state,
            preventScrollReset: true,
          });
        }}
        allowDeselect={false}
        data={shelves.map((p) => ({
          value: p.libraryId,
          label: p.name,
        }))}
      />
      {!audience ? (
        selected ? (
          <Alert color="yellow">
            This library is no longer attached to the collection. Choose another library above.
          </Alert>
        ) : (
          <Text
            size="sm"
            c="dimmed"
          >
            Choose a library to check which games its audience will see.
          </Text>
        )
      ) : library.isError ? (
        <Alert color="red">
          Could not load the audience’s policy.{' '}
          <Button
            {...workspaceActionProps}
            variant="subtle"
            onClick={() => library.refetch()}
          >
            Retry
          </Button>
        </Alert>
      ) : !library.data ? (
        <Text role="status">Loading audience…</Text>
      ) : (
        <AudienceGames
          key={audience.libraryId}
          collection={collection}
          library={library.data}
          liveOnly={!!audience.publishedShelf && !audience.hasShelf}
        />
      )}
    </Stack>
  );
}

function AudienceGames({
  collection,
  library,
  liveOnly,
}: {
  collection: CollectionDetail;
  library: Library;
  liveOnly: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  const inspect = params.get('inspect');
  const [find, setFind] = useState('');
  const [term] = useDebouncedValue(find.trim(), 250);
  const search = useMemberPage(collection.id, collection.nextCursor ? term : '');
  const options = search.data?.items ?? collection.items;
  const listed =
    options.find((t) => t.titleId === inspect) ??
    collection.items.find((t) => t.titleId === inspect);
  const single = useCollectionMember(
    collection.id,
    !listed && collection.nextCursor ? inspect : null,
  );
  const chosen = listed ?? single.data;
  const choices =
    chosen && !options.some((t) => t.titleId === chosen.titleId)
      ? [
          chosen,
          ...options,
        ]
      : options;

  const valid = library.configurationState === 'Valid';
  const visibility = useLibraryTitleVisibility(library.id, valid && chosen ? chosen.titleId : null);
  function returnState(gameId?: string) {
    const origin = new URLSearchParams(params);
    origin.set('library', library.id);
    if (!inspect && gameId) origin.set('inspect', gameId);
    return {
      collectionReturnTo: `${pathname}?${origin}`,
    };
  }
  const gameInput = useRef<HTMLInputElement>(null);
  const initialGame = useRef(chosen?.titleId);
  useEffect(() => {
    if (initialGame.current) gameInput.current?.focus();
  }, []);

  return (
    <>
      {!valid && (
        <Alert color="yellow">
          This library’s policy needs attention.{' '}
          <Text
            component={Link}
            to={`/libraries/${library.id}?tab=games`}
            state={returnState()}
          >
            Review game rules
          </Text>
        </Alert>
      )}
      <AudiencePreview
        libraryId={library.id}
        defaultMode={!liveOnly && needsLibraryRefresh(library) ? 'Draft' : 'Live'}
        collectionId={collection.id}
        onInspect={(title) => {
          const target = new URLSearchParams({
            tab: 'preview',
            mode: 'Draft',
            section: 'shelf',
            shelf: collection.id,
            inspect: title.id,
          });
          navigate(`/libraries/${library.id}?${target}`, {
            state: {
              ...returnState(title.id),
              previewGame: previewGameFacts(title),
            },
          });
        }}
        onReview={() =>
          navigate(`/libraries/${library.id}?review=publication`, {
            state: returnState(),
          })
        }
      />
      {valid && (
        <div className={classes.panel}>
          <Stack gap="md">
            <Title
              order={3}
              className={classes.sectionHeading}
            >
              Game visibility
            </Title>
            <Select
              ref={gameInput}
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
                  state,
                  replace: true,
                  preventScrollReset: true,
                });
              }}
              onSearchChange={setFind}
              nothingFoundMessage={search.isFetching ? 'Searching…' : 'No matching games'}
              data={choices.map((t) => ({
                value: t.titleId,
                label: t.titleName,
              }))}
            />
            {search.error && <Text c="red">{search.error.message}</Text>}
            {single.error && <Text c="red">{single.error.message}</Text>}
            {inspect && !chosen && !single.isFetching && !single.isError && (
              <Text
                size="sm"
                c="dimmed"
              >
                This game is no longer in the collection.
              </Text>
            )}
            {chosen && (
              <GameVisibility
                visibility={visibility}
                collectionLibrary={library}
              />
            )}
          </Stack>
        </div>
      )}
    </>
  );
}
