import {
  Alert,
  Button,
  Group,
  Modal,
  SegmentedControl,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedValue, useMediaQuery } from '@mantine/hooks';
import {
  type GameSelection,
  type LibraryPickGame,
  type LibraryPickScope,
  listLibraryPicks,
} from '@romd/admin-api-client';
import { IconArrowLeft, IconSearch } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { invalidateLibraries, libraryManagementKeys } from '../../hooks/api/useLibraryManagement';
import { ExceptionReview, refusedGames } from './ExceptionReview';
import classes from './Libraries.module.css';
import { labels } from './selectionLabels';
import { applySelection, pickPageSize, previewSelection } from './useLibraryPicks';

type Decision = 'Allow' | 'Exclude' | 'Use library rules';
type Change = {
  game: LibraryPickGame;
  decision: Decision;
  selection: GameSelection;
  library: string;
};

function ExceptionDialog({ change, close }: { change: Change; close: (message?: string) => void }) {
  const { game, decision, selection, library } = change;
  const cache = useQueryClient();
  const compact = useMediaQuery('(max-width: 36em)');
  const allow = decision === 'Allow';
  const review = useQuery({
    queryKey: [
      'review-exception',
      selection,
    ],
    queryFn: ({ signal }) =>
      previewSelection(
        {
          selection,
          review: true,
        },
        signal,
      ),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const save = useMutation({
    mutationFn: (key: string) => applySelection(selection, key),
    retry: false,
    networkMode: 'always',
    onSuccess: () => {
      void invalidateLibraries(cache);
      close(
        `${game.name} · ${allow ? 'Allowed' : decision === 'Exclude' ? 'Excluded' : 'Using library rules'} in draft`,
      );
    },
  });
  const audience = review.data?.audiences.find((a) => a.id === selection.targetId);
  const reason = audience?.outcomes[0]?.reason;
  const refused =
    allow && (refusedGames(audience?.exceptions).length > 0 || reason === 'RefusedClassification');
  const error = review.error ?? save.error;
  const key = review.data?.reviewKey;
  const cancel = () => {
    if (!save.isPending) close();
  };
  return (
    <Modal
      opened
      onClose={cancel}
      withCloseButton={!save.isPending}
      fullScreen={compact}
      title={
        decision === 'Use library rules'
          ? `Use library rules for ${game.name}?`
          : `${decision} ${game.name} in ${library}?`
      }
    >
      <Stack gap="md">
        <Group wrap="nowrap">
          <GameCover url={game.coverUrl} />
          <div>
            <Text fw={600}>{game.name}</Text>
            <Text
              size="sm"
              c="dimmed"
            >
              {game.system.name} · {library}
            </Text>
          </div>
        </Group>
        {review.isFetching && <Skeleton height={96} />}
        {error ? (
          <Alert
            color="orange"
            title="Review again before saving"
          >
            {error.message}
          </Alert>
        ) : (
          audience && (
            <>
              <ExceptionReview exceptions={audience.exceptions} />
              {allow && !refused && game.isExcluded && (
                <Text size="sm">This replaces the existing exclusion.</Text>
              )}
              {decision === 'Exclude' && (
                <Text size="sm">
                  {game.isPicked && 'This replaces the existing allowance. '}This game will stay out
                  of the library, even if another collection adds it.
                </Text>
              )}
              {allow && !refused && (
                <Text size="sm">
                  This game will stay allowed even if it leaves every collection. Audience limits
                  won’t apply to it.
                </Text>
              )}
              {decision === 'Use library rules' && (
                <Text size="sm">
                  Remove this exception and let the collections and audience limits decide.
                </Text>
              )}
              <Text
                fw={600}
                size="sm"
                role="status"
              >
                {audience.draftGains
                  ? 'Enters the draft'
                  : audience.draftLosses
                    ? `Leaves the draft${reason && labels[reason] ? ` · ${labels[reason]}` : ''}`
                    : reason === 'AlreadyIncluded' || reason === 'NewlyIncluded'
                      ? 'Stays in the draft'
                      : reason
                        ? `Outside the draft · ${labels[reason] ?? reason}`
                        : 'No change to game access'}
              </Text>
              <Text
                size="sm"
                c="dimmed"
              >
                Changes apply to everyone assigned to {library} after you publish. Tracking stays
                unchanged.
              </Text>
            </>
          )
        )}
        <Group justify="flex-end">
          <Button
            variant="default"
            disabled={save.isPending}
            onClick={cancel}
          >
            Cancel
          </Button>
          {error ? (
            <Button
              onClick={() => {
                save.reset();
                void review.refetch();
              }}
            >
              Check again
            </Button>
          ) : (
            <Button
              {...workspaceActionProps}
              disabled={!key || !audience || review.isFetching || refused}
              loading={save.isPending}
              onClick={() => key && save.mutate(key)}
            >
              {allow ? `Allow in ${library}` : decision}
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}

export function LibraryExceptions({ libraryId }: { libraryId: string }) {
  const [params, setParams] = useSearchParams();
  const focus = params.get('choiceGame') || undefined;
  const [scope, setScope] = useState<LibraryPickScope>('Exceptions');
  const [text, setText] = useState('');
  const [search] = useDebouncedValue(text.trim(), 220);
  const [pages, setPages] = useState<string[]>([]);
  const [change, setChange] = useState<Change>();
  const [notice, setNotice] = useState<string>();
  const query = {
    scope: focus ? ('Inspect' as const) : scope,
    titleId: focus,
    query: search || undefined,
    cursor: pages.at(-1),
    limit: pickPageSize,
  };
  const result = useQuery({
    queryKey: [
      ...libraryManagementKeys.all,
      'picks',
      libraryId,
      query,
    ],
    queryFn: async ({ signal }) => {
      const response = await listLibraryPicks({
        path: {
          libraryId,
        },
        query,
        signal,
      });
      if (!response.data) throw new Error(response.error?.detail ?? 'Could not load games.');
      return response.data;
    },
    retry: false,
    enabled: search === text.trim(),
  });
  const page = result.data;
  function decide(game: LibraryPickGame, decision: Decision) {
    if (!page) return;
    const ids = [
      game.id,
    ];
    const rules = {
      skip: [],
      pin: [],
      restore: [],
      clearExclusion: game.isExcluded ? ids : [],
      release: decision === 'Use library rules' && game.isPicked ? ids : [],
      exclude: decision === 'Exclude' ? ids : [],
    };
    setChange({
      game,
      decision,
      library: page.name,
      selection: {
        target: 'Library',
        targetId: libraryId,
        revision: page.revision,
        add: decision === 'Allow' ? ids : [],
        remove: [],
        filters: [],
        except: [],
        ...(decision !== 'Allow' || game.isExcluded
          ? {
              rules,
            }
          : {}),
      },
    });
  }
  function select(value: string) {
    if (focus) {
      const next = new URLSearchParams(params);
      next.delete('choiceGame');
      setParams(next, {
        replace: true,
      });
    }
    setScope(value as LibraryPickScope);
    setPages([]);
    setText('');
  }
  return (
    <Stack
      className={classes.page}
      gap="md"
    >
      <Group justify="space-between">
        <Button
          component={Link}
          to="?tab=sources"
          variant="subtle"
          color="gray"
          px={0}
          leftSection={<IconArrowLeft size={15} />}
        >
          Back to Edit library
        </Button>
      </Group>
      <div>
        <Title
          order={1}
          className={classes.heading}
        >
          {page?.name ? `${page.name} · Exceptions` : 'Exceptions'}
        </Title>
        <Text
          size="sm"
          c="dimmed"
        >
          Allow a game past audience limits or exclude it from every collection in this library.
        </Text>
      </div>
      {focus ? (
        <Group>
          <Button
            variant="light"
            onClick={() => select('Exceptions')}
          >
            All exceptions
          </Button>
        </Group>
      ) : (
        <>
          <Group justify="space-between">
            {scope === 'All' ? (
              <Button
                variant="subtle"
                px={0}
                leftSection={<IconArrowLeft size={15} />}
                onClick={() => select('Exceptions')}
              >
                All exceptions
              </Button>
            ) : (
              <>
                <SegmentedControl
                  fullWidth
                  style={{
                    flex: '1 1 245px',
                  }}
                  value={scope}
                  onChange={select}
                  data={[
                    {
                      value: 'Exceptions',
                      label: 'All',
                    },
                    {
                      value: 'Handpicked',
                      label: 'Allowed',
                    },
                    {
                      value: 'Excluded',
                      label: 'Excluded',
                    },
                  ]}
                />
                <Button
                  {...workspaceActionProps}
                  variant="light"
                  onClick={() => select('All')}
                >
                  Find a game
                </Button>
              </>
            )}
          </Group>
          <TextInput
            key={scope}
            aria-label={scope === 'All' ? 'Search all games' : 'Search exceptions'}
            placeholder={scope === 'All' ? 'Search all games' : 'Search exceptions'}
            maxLength={200}
            leftSection={<IconSearch size={16} />}
            value={text}
            onChange={(e) => {
              setText(e.currentTarget.value);
              setPages([]);
            }}
          />
        </>
      )}
      {notice && (
        <Text
          c="teal"
          size="sm"
          role="status"
        >
          {notice}
        </Text>
      )}
      {result.isError ? (
        <Alert color="orange">
          {result.error.message}{' '}
          <Button
            variant="subtle"
            onClick={() => (pages.length ? setPages([]) : void result.refetch())}
          >
            Refresh
          </Button>
        </Alert>
      ) : !page || search !== text.trim() ? (
        <Skeleton height={112} />
      ) : !page.titles.items.length ? (
        <Stack
          align="center"
          py="lg"
        >
          <Text
            c="dimmed"
            size="sm"
          >
            {focus || search || scope === 'All'
              ? 'No games found.'
              : 'No exceptions here. Library rules apply.'}
          </Text>
        </Stack>
      ) : (
        <>
          <Text
            c="dimmed"
            size="sm"
          >
            {page.matchCount.toLocaleString()} {page.matchCount === 1 ? 'game' : 'games'}
          </Text>
          {page.titles.items.map((game) => (
            <Group
              className={classes.panel}
              key={game.id}
              justify="space-between"
              gap="sm"
            >
              <Group
                wrap="nowrap"
                style={{
                  flex: '1 1 260px',
                  minWidth: 0,
                }}
              >
                <GameCover url={game.coverUrl} />
                <div
                  style={{
                    minWidth: 0,
                  }}
                >
                  <Text
                    fw={600}
                    lineClamp={2}
                  >
                    {game.name}
                  </Text>
                  <Text
                    size="sm"
                    c="dimmed"
                  >
                    {game.system.compactLabel || game.system.name} ·{' '}
                    {game.isExcluded ? 'Excluded' : game.isPicked ? 'Allowed' : 'Library rules'}
                    {game.selection?.minimumAge != null && ` · Rated ${game.selection.minimumAge}+`}
                  </Text>
                  {game.selection?.draftReason && (
                    <Text
                      size="xs"
                      c="dimmed"
                    >
                      {labels[game.selection.draftReason] ?? game.selection.draftReason}
                    </Text>
                  )}
                  {game.isPicked && !!game.selection?.limits.length && (
                    <Text
                      size="xs"
                      c="orange"
                    >
                      Bypasses {game.selection.limits.map((r) => labels[r] ?? r).join(' · ')}
                    </Text>
                  )}
                </div>
              </Group>
              <Group gap="xs">
                {(game.isExcluded || game.isPicked) && (
                  <Button
                    size="compact-sm"
                    variant="default"
                    onClick={() => decide(game, 'Use library rules')}
                  >
                    Use library rules
                  </Button>
                )}
                {!game.isPicked && (
                  <Button
                    size="compact-sm"
                    variant="light"
                    onClick={() => decide(game, 'Allow')}
                  >
                    Allow
                  </Button>
                )}
                {!game.isExcluded && (
                  <Button
                    size="compact-sm"
                    color="red"
                    variant="subtle"
                    onClick={() => decide(game, 'Exclude')}
                  >
                    Exclude
                  </Button>
                )}
              </Group>
            </Group>
          ))}
          {(pages.length > 0 || page.titles.nextCursor) && (
            <Group justify="space-between">
              <Button
                variant="default"
                disabled={!pages.length}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                Previous
              </Button>
              <Button
                variant="default"
                disabled={!page.titles.nextCursor}
                onClick={() =>
                  page.titles.nextCursor &&
                  setPages([
                    ...pages,
                    page.titles.nextCursor,
                  ])
                }
              >
                Next games
              </Button>
            </Group>
          )}
        </>
      )}
      {change && (
        <ExceptionDialog
          change={change}
          close={(message) => {
            setChange(undefined);
            if (message) {
              setPages([]);
              setNotice(message);
            }
          }}
        />
      )}
    </Stack>
  );
}
