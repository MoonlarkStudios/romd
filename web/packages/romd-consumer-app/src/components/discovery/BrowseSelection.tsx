import { VisuallyHidden } from '@mantine/core';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import {
  IconAdjustmentsHorizontal,
  IconSearch,
  IconStarFilled,
  IconUsers,
} from '@tabler/icons-react';
import type { PlayLaterMembership } from '../../hooks/usePlayLater';
import { formatRating } from '../../utils/format';
import { PlayLaterButton } from '../library/PlayLaterButton';
import { TitleCardContext } from '../navigation/TitleCardContext';
import { TitleLink } from '../navigation/TitleLink';
import { FaceButtonGlyph } from '../player/PadGlyphs';
import classes from './Browse.module.css';

interface BrowseSelectionProps {
  game: ConsumerTitleCard;
  membership?: PlayLaterMembership;
  onSearch: () => void;
  onFilters: () => void;
}

function Shortcut({ keys, pad }: { keys: string; pad: 'top' | 'left' | 'bottom' | 'trigger' }) {
  return (
    <span
      className={classes.shortcut}
      aria-hidden
    >
      <kbd>{keys}</kbd>
      {pad === 'trigger' ? <kbd>LT</kbd> : <FaceButtonGlyph lit={pad} />}
    </span>
  );
}

export function BrowseSelection({ game, membership, onSearch, onFilters }: BrowseSelectionProps) {
  const rating = formatRating(game.rating);
  return (
    <section
      className={classes.selection}
      aria-label="Selected game"
      data-browse-selection={game.id}
      data-controller-skip
    >
      <div className={classes.details}>
        <span
          className={`romd-section-heading ${classes.name}`}
          title={game.name}
        >
          {game.name}
        </span>
        {rating && (
          <span className={classes.rating}>
            <IconStarFilled
              size={16}
              aria-hidden
            />
            <VisuallyHidden>Rating </VisuallyHidden>
            {rating}
            <VisuallyHidden> out of 100</VisuallyHidden>
          </span>
        )}
        {game.genre && <span className={classes.genre}>{game.genre}</span>}
        {!!game.players && game.players > 0 && (
          <span className={classes.players}>
            <IconUsers
              size={18}
              aria-hidden
            />
            {game.players === 1 ? '1 player' : `${game.players} players`}
          </span>
        )}
      </div>
      <div className={classes.actions}>
        <button
          type="button"
          aria-label="Find a game"
          onClick={onSearch}
        >
          <Shortcut
            keys="/"
            pad="top"
          />
          <IconSearch
            size={20}
            aria-hidden
          />
          <span className={classes.label}>Search</span>
        </button>
        <button
          type="button"
          aria-label="Filter games"
          onClick={onFilters}
        >
          <Shortcut
            keys="F"
            pad="trigger"
          />
          <IconAdjustmentsHorizontal
            size={20}
            aria-hidden
          />
          <span className={classes.label}>Filters</span>
        </button>
        <PlayLaterButton
          title={game}
          membership={membership}
          shortcut={
            <Shortcut
              keys="X"
              pad="left"
            />
          }
        />
        <TitleCardContext value={game}>
          <TitleLink
            to={`/titles/${game.id}`}
            cardLinkRole="cover"
            className={classes.view}
          >
            <Shortcut
              keys="Enter"
              pad="bottom"
            />
            View game
          </TitleLink>
        </TitleCardContext>
      </div>
    </section>
  );
}
