import { ActionIcon, Button, Group, Modal, Text } from '@mantine/core';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { IconArrowRight, IconDice5, IconRefresh } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { usePlayLaterMembership } from '../../hooks/usePlayLater';
import { PlayLaterButton } from '../library/PlayLaterButton';
import { TitleLink } from '../navigation/TitleLink';
import { StatusState } from '../status/StatusState';
import { GamePreview } from './GamePreview';
import { chooseGame, type PickSource, pickScope, remainingGames } from './gamePicker';

interface PickProps {
  source: PickSource;
  label: string;
  games: ConsumerTitleCard[];
  cursor?: string | null;
  disabled?: boolean;
  size?: 'sm' | 'md';
  compact?: boolean;
}

export function SurpriseMe(props: PickProps) {
  const [open, setOpen] = useState(false);
  const { user } = useAuth();
  const scope = JSON.stringify([
    user?.id,
    ...pickScope(props.source),
  ]);
  const trigger = {
    onClick: () => setOpen(true),
    disabled: !props.games.length || props.disabled,
  };
  return (
    <>
      {props.compact ? (
        <ActionIcon
          variant="default"
          size="input-md"
          radius="xl"
          aria-label="Surprise me"
          title="Surprise me"
          {...trigger}
        >
          <IconDice5 size={20} />
        </ActionIcon>
      ) : (
        <Button
          variant="default"
          size={props.size ?? 'md'}
          leftSection={<IconDice5 size={18} />}
          {...trigger}
        >
          Surprise me
        </Button>
      )}
      <Modal
        opened={open}
        onClose={() => setOpen(false)}
        centered
        size="lg"
        title="Surprise me"
        padding="md"
        closeButtonProps={{
          'aria-label': 'Close suggestion',
        }}
      >
        {open && (
          <GamePicker
            key={scope}
            {...props}
            account={user?.id}
            scope={scope}
          />
        )}
      </Modal>
    </>
  );
}

function GamePicker({
  source,
  games,
  cursor,
  account,
  scope,
  label,
}: PickProps & {
  account?: string;
  scope: string;
}) {
  const rest = useQuery({
    queryKey: [
      'consumer',
      'picks',
      account,
      source,
      cursor,
    ],
    queryFn: ({ signal }) => (cursor ? remainingGames(source, cursor, signal) : []),
    enabled: !!cursor,
    retry: false,
    staleTime: 60000,
  });
  if (cursor && rest.isError)
    return (
      <StatusState
        kind="error"
        message="Could not load all games."
        onRetry={() => void rest.refetch()}
        retrying={rest.isFetching}
      />
    );
  if (cursor && !rest.data)
    return (
      <StatusState
        kind="loading"
        label="Finding a game"
      />
    );
  const all = new Map(
    [
      ...games,
      ...(rest.data ?? []),
    ].map((game) => [
      game.id,
      game,
    ]),
  );
  return (
    <Suggestion
      games={Array.from(all.values())}
      scope={scope}
      label={label}
    />
  );
}

function previousPicks(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function Suggestion({
  games,
  scope,
  label,
}: Pick<PickProps, 'games' | 'label'> & {
  scope: string;
}) {
  const key = `romd.picks.${scope}`;
  function draw(history: string[]) {
    const game = chooseGame(games, history);
    return {
      game,
      seen: game
        ? [
            ...history,
            game.id,
          ]
        : history,
    };
  }
  const [{ game, seen }, setRound] = useState(() => draw(previousPicks(key)));
  const primary = useRef<HTMLAnchorElement>(null);
  const membership = usePlayLaterMembership(
    game
      ? [
          {
            items: [
              game,
            ],
          },
        ]
      : [],
  );
  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(seen));
    } catch {
      /* The current round still works without storage. */
    }
  }, [
    key,
    seen,
  ]);
  useEffect(() => {
    if (!game || !primary.current) return;
    if (
      document.activeElement === document.body ||
      document.activeElement?.closest('.mantine-Modal-header')
    )
      primary.current.focus();
  }, [
    game,
  ]);

  const tried = new Set(seen);
  const exhausted = games.every((item) => tried.has(item.id));
  return (
    <>
      <div
        aria-live="polite"
        aria-atomic="true"
      >
        {game ? (
          <GamePreview
            variant="pick"
            game={game}
            eyebrow={<span className="romd-eyebrow">{label}</span>}
          />
        ) : (
          <Text
            py="xl"
            ta="center"
          >
            You’ve seen every game in this selection.
          </Text>
        )}
      </div>
      <Group
        justify="center"
        gap="xs"
        mt="md"
      >
        {game && (
          <Button
            component={TitleLink}
            ref={primary}
            data-autofocus
            to={`/titles/${game.id}`}
            rightSection={<IconArrowRight size={16} />}
            size="md"
          >
            View game
          </Button>
        )}
        {(!game || games.length > 1) && (
          <Button
            size="md"
            variant="default"
            leftSection={<IconRefresh size={16} />}
            onClick={() => setRound(draw(exhausted ? [] : seen))}
          >
            {exhausted || !game ? 'Start over' : 'Pick another'}
          </Button>
        )}
        {game && (
          <PlayLaterButton
            title={game}
            membership={membership.get(game.id)}
          />
        )}
      </Group>
    </>
  );
}
