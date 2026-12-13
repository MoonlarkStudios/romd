import { ActionIcon } from '@mantine/core';
import type {
  ConsumerPlatformSummary,
  ConsumerTitleCard,
  LibraryContext,
  LibraryFacet,
} from '@romd/consumer-api-client';
import { IconChevronLeft, IconChevronRight, IconDeviceGamepad2 } from '@tabler/icons-react';
import { useCallback, useRef, useState } from 'react';
import { useAvailableArtwork } from '../../pages/ConsoleArtwork';
import { ArtworkImage } from '../library/ArtworkImage';
import { gameCount } from '../library/CollectionCards';
import classes from './DiscoveryStrip.module.css';

function ConsoleArt({ system }: { system?: ConsumerPlatformSummary }) {
  const portrait = useAvailableArtwork(system?.consoleArtwork ?? system?.icon);
  return portrait.src ? (
    <img
      {...portrait}
      alt=""
      loading="lazy"
    />
  ) : (
    <IconDeviceGamepad2
      size={28}
      aria-hidden
    />
  );
}

export function systemLabel(facet: LibraryFacet, system?: ConsumerPlatformSummary) {
  const name = system?.shortName;
  if (!name) return facet.name;
  if (name.length <= 4) return name.toUpperCase();
  return name === facet.id ? name[0].toUpperCase() + name.slice(1) : name;
}

function genreGame(genre: LibraryFacet, games: ConsumerTitleCard[]) {
  return games.find(
    (g) =>
      g.genre?.split(',').some((name) => name.trim() === genre.name) &&
      g.artwork?.some((a) => a.role === 'Poster'),
  );
}

export function DiscoveryStrip({
  library,
  consoles,
  games,
  systemKey,
  genre,
  onFilter,
}: {
  library: LibraryContext;
  consoles: Map<string, ConsumerPlatformSummary>;
  games: ConsumerTitleCard[];
  systemKey: string | null;
  genre: string | null;
  onFilter: (key: string, value: string | null) => void;
}) {
  const [byGenre, setByGenre] = useState(Boolean(genre));
  // Filters replace the grid, but all facets should keep their artwork.
  const [samples] = useState(() => games);
  // Facet counts in the API are library-wide. Only show them when they
  // represent the result of selecting this tile.
  const showCounts = byGenre ? !systemKey : !genre;
  const row = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({
    left: false,
    right: false,
  });
  const facets = byGenre ? library.genres : library.platforms;
  const observeRow = useCallback((element: HTMLElement | null) => {
    row.current = element;
    if (!element) return;
    function measure() {
      if (!element) return;
      const left = element.scrollLeft > 2;
      const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 2;
      setEdges((prev) =>
        prev.left === left && prev.right === right
          ? prev
          : {
              left,
              right,
            },
      );
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    for (const child of element.children) observer?.observe(child);
    element.addEventListener('scroll', measure);
    measure();
    return () => {
      row.current = null;
      observer?.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, []);
  const shift = (direction: number) =>
    row.current?.scrollBy({
      left: direction * row.current.clientWidth * 0.8,
    });
  const label = byGenre ? 'Genres' : 'Systems';
  return (
    <div className={classes.strip}>
      <div className={classes.mode}>
        <button
          type="button"
          aria-pressed={!byGenre}
          onClick={() => setByGenre(false)}
        >
          Systems
        </button>
        <button
          type="button"
          aria-pressed={byGenre}
          onClick={() => setByGenre(true)}
        >
          Genres
        </button>
      </div>
      <div className={classes.scroll}>
        {edges.left && (
          <ActionIcon
            variant="default"
            size="sm"
            tabIndex={-1}
            data-controller-skip
            radius="xl"
            className={classes.previous}
            aria-label={`Previous ${label.toLowerCase()}`}
            onClick={() => shift(-1)}
          >
            <IconChevronLeft size={18} />
          </ActionIcon>
        )}
        <section
          ref={observeRow}
          key={label}
          className={classes.row}
          aria-label={label}
        >
          {facets.map((facet) => {
            const system = consoles.get(facet.id);
            const labelText = byGenre ? facet.name : systemLabel(facet, system);
            const count = showCounts ? gameCount(Number(facet.count)) : null;
            const selected = byGenre ? genre === facet.name : systemKey === facet.id;
            const game = byGenre ? genreGame(facet, samples) : null;
            return (
              <button
                type="button"
                className={classes.tile}
                title={facet.name}
                aria-label={count ? `${labelText} ${count}` : labelText}
                key={facet.id}
                aria-pressed={selected}
                onClick={() =>
                  onFilter(
                    byGenre ? 'genre' : 'systemKey',
                    selected ? null : byGenre ? facet.name : facet.id,
                  )
                }
              >
                <span className={classes.art}>
                  {byGenre ? (
                    game ? (
                      <ArtworkImage
                        artwork={game.artwork}
                        fullImagePosition="center"
                        style={{
                          height: '100%',
                        }}
                      />
                    ) : (
                      <IconDeviceGamepad2
                        size={24}
                        aria-hidden
                      />
                    )
                  ) : (
                    <ConsoleArt system={system} />
                  )}
                </span>
                <span className={classes.tileName}>
                  {labelText}
                  {count && <span className="romd-metadata">{count}</span>}
                </span>
              </button>
            );
          })}
        </section>
        {edges.right && (
          <ActionIcon
            variant="default"
            size="sm"
            tabIndex={-1}
            data-controller-skip
            radius="xl"
            className={classes.next}
            aria-label={`Next ${label.toLowerCase()}`}
            onClick={() => shift(1)}
          >
            <IconChevronRight size={18} />
          </ActionIcon>
        )}
      </div>
    </div>
  );
}
