import { Anchor, Button, Group, Text } from '@mantine/core';
import type { LibraryPickGame } from '@romd/admin-api-client';
import {
  IconArrowBackUp,
  IconBan,
  IconBooks,
  IconFilter,
  IconPin,
  IconPlus,
  IconRotateClockwise2,
} from '@tabler/icons-react';
import { Link, useLocation } from 'react-router';
import { GameCover } from '../../components/GameCover';
import { titleSectionPath } from '../../components/Title/titleSections';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { rememberCatalogPosition } from '../Catalog/catalogNavigation';
import { GameExplanation } from './GameExplanation';
import { labels } from './GameSelectionReview';
import classes from './SelectionWorkspace.module.css';
import { type LibraryPicksState, pickLimit } from './useLibraryPicks';

function status(game: LibraryPickGame, browser: LibraryPicksState) {
  const selection = game.selection;
  const rules = selection?.ruleKeys.length ?? 0;
  const collections = selection?.collections.length ?? 0;
  const source = browser.page?.summary?.collections.find(
    (c) => c.id === selection?.collections[0]?.collectionId,
  );
  if (game.isExcluded) return 'Excluded here';
  if (game.isSkipped) return 'Skipped';
  if (game.isAutomatic && !rules) return 'Leaving on update';
  if (game.isPicked && !game.isAutomatic) return rules ? 'Pinned' : 'Handpicked';
  if (rules && browser.collection && !game.isPicked) return 'Arriving on update';
  if (collections > 1) return `${collections} collections`;
  if (source) return source.role === 'Include' ? source.name : `${source.name} · ${source.role}`;
  if (!browser.collection && rules > 1) return `${rules} rules`;
  if (game.isAutomatic) return 'Automatic';
  if (selection?.matchesBuilder) return 'Library rules';
  if (selection?.libraryInputs.length) return 'Library input';
  return 'Outside selection';
}

type RowProps = {
  game: LibraryPickGame;
  browser: LibraryPicksState;
  targetId: string;
};
function NoteLink({ game }: { game: LibraryPickGame }) {
  const location = useLocation();
  return (
    <Anchor
      component={Link}
      size="xs"
      id={`selection-note-${game.id}`}
      aria-label={`Edit note for ${game.name} in Build`}
      to={`?tab=build#note-${game.id}`}
      onClick={(event) => rememberCatalogPosition(location.pathname + location.search, event)}
    >
      Note in Build
    </Anchor>
  );
}

function Actions({ game, browser }: RowProps) {
  const { collection, choices, pins, changes, selection } = browser;
  const { id, name } = game;
  const pinned = pins.includes(id);
  const staged =
    choices.get(id) ??
    (pinned
      ? 'pin'
      : changes.some((g) => g.id === id)
        ? game.isSkipped
          ? 'restore'
          : 'skip'
        : undefined);
  const disabled =
    browser.stale || browser.save.isPending || browser.checking || !!browser.matchError;
  if (staged) {
    const text = {
      pin: 'Pin',
      release: 'Remove pick',
      exclude: 'Exclude',
      clearExclusion: 'Clear exclusion',
      skip: 'Skip',
      restore: 'Restore',
    }[staged];
    return (
      <Group gap="xs">
        <Text
          size="xs"
          fw={600}
        >
          {staged === 'release' && game.selection?.ruleKeys.length ? 'Unpin' : text}
        </Text>
        <Button
          {...workspaceActionProps}
          size="xs"
          variant="light"
          disabled={browser.stale || browser.save.isPending}
          aria-label={`Undo change to ${name}`}
          leftSection={<IconArrowBackUp size={14} />}
          onClick={() =>
            browser.undo({
              ...game,
              matched: false,
              ruleAction: pinned ? 'Pin' : undefined,
            })
          }
        >
          Undo
        </Button>
      </Group>
    );
  }
  if (browser.updating && selection) return null;
  const props = {
    ...workspaceActionProps,
    size: 'xs',
    variant: 'default',
    disabled: disabled || changes.length + choices.size + pins.length >= pickLimit,
  };
  const manual = game.isPicked && !game.isAutomatic;
  const matches = !!game.selection?.ruleKeys.length;
  const release = matches && !game.isSkipped ? 'Unpin' : 'Remove pick';
  if (game.isExcluded)
    return (
      <Button
        {...props}
        aria-label={`Clear exclusion for ${name}`}
        onClick={() => browser.choose(id, 'clearExclusion')}
      >
        Clear exclusion
      </Button>
    );
  if (game.selection?.hasNote) return <NoteLink game={game} />;
  return (
    <>
      {game.isAutomatic && (
        <Button
          {...props}
          aria-label={`Pin ${name}`}
          onClick={() => browser.pin(game)}
          leftSection={<IconPin size={14} />}
        >
          {matches ? 'Pin' : 'Pin to keep'}
        </Button>
      )}
      {(game.isSkipped || (game.isAutomatic && matches)) && (
        <Button
          {...props}
          aria-label={`${game.isSkipped ? 'Restore' : 'Skip'} ${name}`}
          onClick={() =>
            browser.stage([
              game,
            ])
          }
        >
          {game.isSkipped ? 'Restore' : 'Skip'}
        </Button>
      )}
      {manual && !game.isSkipped && (
        <Button
          {...props}
          aria-label={`${release} · ${name}`}
          onClick={() => browser.choose(id, 'release')}
        >
          {release}
        </Button>
      )}
      {collection && !game.isPicked && !game.isSkipped && matches && (
        <Button
          {...props}
          onClick={() => browser.beginRuleReview()}
          disabled={props.disabled || !!selection}
        >
          {browser.smart ? 'Review now' : 'Review updates'}
        </Button>
      )}
      {!collection && (game.selection?.selected || game.isLive || manual) && (
        <Button
          {...props}
          variant="subtle"
          color="red"
          aria-label={`Exclude ${name} from ${browser.page?.name} only`}
          onClick={() => browser.choose(id, 'exclude')}
        >
          Exclude here
        </Button>
      )}
    </>
  );
}

export function SelectionRow(props: RowProps) {
  const { game, browser, targetId } = props;
  const detail = game.selection;
  const { collection } = browser;
  const count = detail?.ruleKeys.length ?? 0;
  const pending =
    (game.isAutomatic && !count) || (collection && !game.isPicked && !game.isSkipped && count > 0);
  const Icon =
    game.isExcluded || game.isSkipped
      ? IconBan
      : pending
        ? IconRotateClockwise2
        : game.isPicked && !game.isAutomatic
          ? IconPin
          : detail?.collections.length
            ? IconBooks
            : count
              ? IconFilter
              : IconPlus;
  const description = collection
    ? game.isSkipped && !count
      ? 'No current match'
      : count
        ? `${count} matching ${count === 1 ? 'rule' : 'rules'}`
        : game.isPicked && !game.isAutomatic
          ? 'Added individually'
          : null
    : detail?.draftReason
      ? `${game.isLive ? 'Live · ' : ''}${labels[detail.draftReason] ?? detail.draftReason}`
      : game.isLive
        ? 'Draft & Live'
        : 'Draft only';
  return (
    <li
      className={classes.row}
      data-staged={browser.staged(game) || browser.choices.has(game.id) || undefined}
    >
      <div className={classes.game}>
        <GameCover
          url={game.coverUrl}
          className={classes.cover}
        />
        <div>
          <Text
            component={Link}
            to={titleSectionPath(game.id)}
            size="sm"
            fw={600}
          >
            {game.name}
          </Text>
          <Group gap={7}>
            <Text
              size="xs"
              c="dimmed"
            >
              {game.system.compactLabel || game.system.name}
              {game.releaseDate ? ` · ${game.releaseDate.slice(0, 4)}` : ''}
            </Text>
            <GameExplanation
              compact
              inside
              targetId={targetId}
              collection={collection}
              gameId={game.id}
              name={game.name}
            />
          </Group>
        </div>
      </div>
      <div className={classes.status}>
        <Group
          gap={6}
          wrap="nowrap"
        >
          <Icon
            size={15}
            className={classes.marker}
          />
          <Text
            size="sm"
            fw={500}
            c={pending ? 'orange' : undefined}
          >
            {status(game, browser)}
          </Text>
        </Group>
        {description && (
          <Text
            size="xs"
            c={detail?.draftReason && !game.isExcluded ? 'orange' : 'dimmed'}
          >
            {description}
          </Text>
        )}
      </div>
      <div className={classes.actions}>
        <Actions {...props} />
      </div>
    </li>
  );
}
