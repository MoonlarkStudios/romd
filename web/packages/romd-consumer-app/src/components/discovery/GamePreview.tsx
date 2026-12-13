import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { type ReactNode, useState } from 'react';
import { ArtworkFallback } from '../library/ArtworkFallback';
import { ArtworkImage } from '../library/ArtworkImage';
import classes from './GamePreview.module.css';

export function GamePreview({
  game,
  variant = 'browse',
  eyebrow,
}: {
  game: ConsumerTitleCard;
  variant?: 'browse' | 'pick' | 'series';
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
      />
    </div>
  );
}

function Scene({
  game,
  variant,
  eyebrow,
}: {
  game: ConsumerTitleCard;
  variant: string;
  eyebrow: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const landscape = game.artwork?.some((item) => item.role === 'Backdrop' && item.url)
    ? 'Backdrop'
    : game.artwork?.some((item) => item.role === 'Hero' && item.url)
      ? 'Hero'
      : null;
  const withCover = variant !== 'browse' || !landscape || failed;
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
            priority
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
            priority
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
              priority
              alt={game.name}
              fallback={name}
            />
          ) : (
            name
          )}
        </div>
        <div className={`romd-body ${classes.facts}`}>{facts.join('  ·  ')}</div>
      </div>
    </div>
  );
}
