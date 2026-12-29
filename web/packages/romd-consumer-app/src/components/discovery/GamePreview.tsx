import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { SeriesCover } from '@romd/consumer-ui';
import type { ReactNode } from 'react';
import { ArtworkFallback } from '../library/ArtworkFallback';
import { ArtworkImage } from '../library/ArtworkImage';
import { GameLandscape, useLandscape } from '../library/GameBackdrop';
import classes from './GamePreview.module.css';

export function GamePreview({
  game,
  variant,
  eyebrow,
  metadata,
}: {
  game: ConsumerTitleCard;
  variant: 'pick' | 'series' | 'recent';
  metadata?: ReactNode;
  eyebrow?: ReactNode;
}) {
  const { landscape, onError } = useLandscape(game);
  const withCover = variant === 'series' || variant === 'pick' || !landscape;
  const facts = [
    game.system.compactLabel,
    game.releaseDate?.slice(0, 4),
    game.genre,
    game.players ? (game.players === 1 ? '1 player' : `${game.players} players`) : null,
  ].filter(Boolean);
  const name = <span className="romd-section-heading">{game.name}</span>;
  const poster = (
    <ArtworkImage
      artwork={game.artwork}
      fullImagePosition="center"
      style={{
        height: '100%',
      }}
      priority={variant !== 'recent'}
      fallback={<ArtworkFallback name={game.name} />}
    />
  );
  const logo =
    variant !== 'pick' && game.artwork?.some((a) => a.role === 'Logo' && a.url) ? (
      <ArtworkImage
        artwork={game.artwork}
        artworkRole="Logo"
        style={{
          height: '100%',
          aspectRatio: 'auto',
        }}
        priority={variant !== 'recent'}
        alt={game.name}
        fallback={name}
      />
    ) : (
      name
    );
  if (variant === 'series')
    return (
      <SeriesCover
        game={game}
        poster={poster}
        logo={logo}
        metadata={metadata ?? facts.join('  ·  ')}
        renderLandscape={(className) => (
          <GameLandscape
            className={className}
            landscape={landscape}
            priority
            onError={onError}
          />
        )}
      />
    );
  return (
    <div
      className={classes.stage}
      data-variant={variant}
    >
      <GameLandscape
        className={classes.landscape}
        landscape={landscape}
        priority={variant !== 'recent'}
        onError={onError}
      />
      <div
        key={game.id}
        className={classes.scene}
        data-cover={withCover || undefined}
      >
        {withCover && <div className={classes.cover}>{poster}</div>}
        <div className={classes.info}>
          {eyebrow}
          <div className={classes.name}>{logo}</div>
          <div className={`romd-body ${classes.facts}`}>{metadata ?? facts.join('  ·  ')}</div>
        </div>
      </div>
    </div>
  );
}
