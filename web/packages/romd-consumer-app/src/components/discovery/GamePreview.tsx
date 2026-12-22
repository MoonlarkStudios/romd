import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { type ReactNode, useState } from 'react';
import { ArtworkFallback } from '../library/ArtworkFallback';
import { ArtworkImage } from '../library/ArtworkImage';
import classes from './GamePreview.module.css';

export function GamePreview({
  game,
  variant = 'browse',
  eyebrow,
  metadata,
}: {
  game: ConsumerTitleCard;
  variant?: 'browse' | 'pick' | 'series' | 'recent';
  metadata?: ReactNode;
  eyebrow?: ReactNode;
}) {
  return (
    <div
      className={classes.stage}
      data-variant={variant}
    >
      <Scene
        key={game.id}
        game={game}
        variant={variant}
        eyebrow={eyebrow}
        metadata={metadata}
      />
    </div>
  );
}

function Scene({
  game,
  variant,
  eyebrow,
  metadata,
}: {
  game: ConsumerTitleCard;
  variant: string;
  metadata?: ReactNode;
  eyebrow: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const landscape = game.artwork?.some((item) => item.role === 'Backdrop' && item.url)
    ? 'Backdrop'
    : game.artwork?.some((item) => item.role === 'Hero' && item.url)
      ? 'Hero'
      : null;
  const withCover = variant === 'series' || variant === 'pick' || !landscape || failed;
  const facts = [
    game.system.compactLabel,
    game.releaseDate?.slice(0, 4),
    game.genre,
    game.players ? (game.players === 1 ? '1 player' : `${game.players} players`) : null,
  ].filter(Boolean);
  const name = (
    <span className={variant === 'browse' ? 'romd-page-heading' : 'romd-section-heading'}>
      {game.name}
    </span>
  );
  return (
    <div
      className={classes.scene}
      data-cover={withCover || undefined}
    >
      {!!landscape && !failed && (
        <div className={classes.landscape}>
          <ArtworkImage
            artwork={game.artwork}
            artworkRole={landscape}
            style={{
              height: '100%',
            }}
            priority={variant !== 'recent'}
            onError={() => setFailed(true)}
          />
        </div>
      )}
      {withCover && (
        <div className={classes.cover}>
          <ArtworkImage
            artwork={game.artwork}
            fullImagePosition="center"
            style={{
              height: '100%',
            }}
            priority={variant !== 'recent'}
            fallback={<ArtworkFallback name={game.name} />}
          />
        </div>
      )}
      <div className={classes.info}>
        {eyebrow}
        <div className={classes.name}>
          {variant !== 'pick' && game.artwork?.some((a) => a.role === 'Logo' && a.url) ? (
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
          )}
        </div>
        <div className={`romd-body ${classes.facts}`}>{metadata ?? facts.join('  ·  ')}</div>
      </div>
    </div>
  );
}
