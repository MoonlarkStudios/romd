import { Stack, Text, Title } from '@mantine/core';
import type { ConsumerPlatformSummary } from '@romd/consumer-api-client';
import { IconArrowRight } from '@tabler/icons-react';
import { Link } from 'react-router';
import { formatCount } from '../utils/format';
import { ConsoleLogo, useAvailableArtwork } from './ConsoleArtwork';
import classes from './Consoles.module.css';

export function ConsoleCard({
  system,
  headingLevel = 2,
  variant = 'picker',
  listEntryKey,
  listSearch,
  selected,
}: {
  system: ConsumerPlatformSummary;
  headingLevel?: 2 | 3;
  variant?: 'picker' | 'era' | 'timeline';
  selected?: boolean;
  listEntryKey?: string;
  listSearch?: string;
}) {
  const portrait = useAvailableArtwork(system.consoleArtwork);
  const isPicker = variant === 'picker';
  const isTimeline = variant === 'timeline';
  return (
    <li className={classes.gridItem}>
      {variant === 'era' && (
        <div className={`romd-metadata ${classes.year}`}>
          {system.releaseYear == null ? (
            'Year unknown'
          ) : (
            <time dateTime={String(system.releaseYear)}>{system.releaseYear}</time>
          )}
        </div>
      )}
      <Link
        className={classes.card}
        data-variant={variant}
        data-selected={selected || undefined}
        data-controller-default
        data-controller-label={system.name}
        data-controller-select="Browse games"
        to={`/systems/${encodeURIComponent(system.key)}`}
        data-console-card={listEntryKey ? system.key : undefined}
        state={
          listEntryKey
            ? {
                consoleCardReturn: {
                  systemKey: system.key,
                  entryKey: listEntryKey,
                  search: listSearch,
                },
              }
            : undefined
        }
      >
        {isTimeline && (
          <span className={`romd-card-title ${classes.launchYear}`}>
            {system.releaseYear == null ? (
              'Undated'
            ) : (
              <time dateTime={String(system.releaseYear)}>{system.releaseYear}</time>
            )}
          </span>
        )}
        <div className={classes.artwork}>
          {portrait.src ? (
            <img
              {...portrait}
              alt=""
              loading="lazy"
              decoding="async"
              className={classes.portrait}
            />
          ) : (
            <ConsoleLogo
              icon={system.icon}
              fallback
            />
          )}
        </div>
        <div className={classes.cardInfo}>
          <Stack gap={4}>
            {variant === 'era' && portrait.src && <ConsoleLogo icon={system.icon} />}
            <Title
              order={headingLevel}
              className={`romd-card-title ${classes.cardName}`}
            >
              {system.name}
            </Title>
            <Text className={`romd-metadata ${classes.facts}`}>
              {system.manufacturer && <span>{system.manufacturer}</span>}
              {isPicker && system.releaseYear != null && (
                <time dateTime={String(system.releaseYear)}>{system.releaseYear}</time>
              )}
              <span className={classes.gameCount}>
                {formatCount(system.titleCount)} {system.titleCount === 1 ? 'game' : 'games'}
              </span>
            </Text>
          </Stack>
          {!isPicker && (
            <span
              className={classes.arrow}
              aria-hidden
            >
              <IconArrowRight size={17} />
            </span>
          )}
        </div>
      </Link>
    </li>
  );
}
