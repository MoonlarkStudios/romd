import { Stack, Text, Title } from '@mantine/core';
import type { ConsumerPlatformSummary } from '@romd/consumer-api-client';
import { IconArrowRight } from '@tabler/icons-react';
import { Link } from 'react-router';
import { ConsoleLogo, useAvailableArtwork } from './ConsoleArtwork';
import classes from './Consoles.module.css';

export function ConsoleCard({
  system,
  headingLevel = 2,
  variant = 'picker',
  listEntryKey,
}: {
  system: ConsumerPlatformSummary;
  headingLevel?: 2 | 3;
  variant?: 'picker' | 'era';
  listEntryKey?: string;
}) {
  const portrait = useAvailableArtwork(system.consoleArtwork);
  const isPicker = variant === 'picker';
  return (
    <li className={classes.gridItem}>
      {!isPicker && (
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
                },
              }
            : undefined
        }
      >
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
            {!isPicker && portrait.src && <ConsoleLogo icon={system.icon} />}
            <Title
              order={headingLevel}
              className={classes.cardName}
            >
              {system.name}
            </Title>
            <Text
              size="sm"
              c="dimmed"
            >
              {[
                system.manufacturer,
                isPicker ? system.releaseYear : null,
                `${system.titleCount} ${system.titleCount === 1 ? 'game' : 'games'}`,
              ]
                .filter(Boolean)
                .join(' · ')}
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
