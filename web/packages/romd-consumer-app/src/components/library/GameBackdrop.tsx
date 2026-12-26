import { useDebouncedCallback, useReducedMotion } from '@mantine/hooks';
import type { ConsumerTitleCard } from '@romd/consumer-api-client';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { ArtworkImage } from './ArtworkImage';
import classes from './GameBackdrop.module.css';

function landscapeFor(game?: ConsumerTitleCard) {
  const artwork = game?.artwork;
  for (const role of [
    'Backdrop',
    'Hero',
  ] as const) {
    const image = artwork?.find((item) => item.role === role && item.url);
    if (image)
      return {
        artwork,
        role,
        key: JSON.stringify([
          role,
          image.url,
          image.contentVersion,
        ]),
      };
  }
}

type Landscape = NonNullable<ReturnType<typeof landscapeFor>>;

export function useLandscape(game?: ConsumerTitleCard) {
  const [failed, setFailed] = useState<string>();
  const image = landscapeFor(game);
  useEffect(() => {
    if (failed && failed !== image?.key) setFailed(undefined);
  }, [
    failed,
    image?.key,
  ]);
  return {
    landscape: image?.key === failed ? undefined : image,
    onError: () => setFailed(image?.key),
  };
}

/** Keep the current landscape painted until its replacement has actually loaded. */
export function GameLandscape({
  landscape: target,
  className,
  priority,
  onError,
}: {
  landscape?: Landscape;
  className: string;
  priority?: boolean;
  onError: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const [loaded, setLoaded] = useState<Landscape[]>([]);
  const ready = loaded.find((frame) => frame.key === target?.key);
  const active = target && (ready ?? loaded.at(-1));
  const layers =
    target && !ready
      ? [
          ...loaded,
          target,
        ]
      : loaded;

  useEffect(() => {
    // A quick reversal can bring a fading layer back to the front.
    if (reducedMotion && loaded.length > (active ? 1 : 0)) {
      setLoaded(
        active
          ? [
              active,
            ]
          : [],
      );
    } else if (active && active !== loaded.at(-1)) {
      setLoaded([
        ...loaded.filter((item) => item !== active),
        active,
      ]);
    }
  }, [
    active,
    loaded,
    reducedMotion,
  ]);

  if (!layers.length) return null;
  return (
    <div
      className={`${className} ${classes.landscape}`}
      data-visible={!!active || undefined}
      aria-hidden
    >
      <div className={classes.blend}>
        {layers.map((frame) => (
          <div
            key={frame.key}
            className={classes.layer}
            data-active={frame === active || undefined}
            onTransitionEnd={(event) => {
              if (event.target === event.currentTarget && frame !== active)
                setLoaded((previous) => previous.filter((item) => item !== frame));
            }}
          >
            <ArtworkImage
              artwork={frame.artwork}
              artworkRole={frame.role}
              priority={priority}
              style={{
                height: '100%',
                aspectRatio: 'auto',
              }}
              onReady={() => {
                // Cap retained images even if a hidden tab misses transitionend.
                if (frame === target && !ready)
                  setLoaded([
                    ...loaded.slice(-2),
                    frame,
                  ]);
              }}
              onError={frame.key === target?.key ? onError : undefined}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

export function GameBackdrop({ game }: { game?: ConsumerTitleCard }) {
  const landscape = useLandscape(game);
  return (
    <GameLandscape
      className="romd-game-backdrop"
      {...landscape}
    />
  );
}

const ShelfSelection = createContext<((game?: ConsumerTitleCard) => void) | null>(null);

/** One backdrop survives the gap between leaving one rail and settling on another. */
export function HomeBackdrops({ children }: { children: ReactNode }) {
  const [game, setGame] = useState<ConsumerTitleCard>();
  const clear = useDebouncedCallback(() => setGame(undefined), 450);
  const select = useCallback(
    (next?: ConsumerTitleCard) => {
      if (!next) return clear();
      clear.cancel();
      setGame(next);
    },
    [
      clear,
    ],
  );
  return (
    <ShelfSelection value={select}>
      <div className="romd-home">
        <GameBackdrop game={game} />
        {children}
      </div>
    </ShelfSelection>
  );
}

export function ShelfBackdrop({ game }: { game?: ConsumerTitleCard }) {
  const select = useContext(ShelfSelection);
  useEffect(() => {
    if (!select || !game) return;
    select(game);
    return () => select(undefined);
  }, [
    game,
    select,
  ]);
  return select ? null : <GameBackdrop game={game} />;
}
