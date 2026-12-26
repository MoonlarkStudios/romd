import { Button, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { LibraryFacet } from '@romd/consumer-api-client';
import { romdMotion } from '@romd/foundation';
import { IconCheck, IconSearch } from '@tabler/icons-react';
import { useRef, useState } from 'react';
import {
  type ConsumerCatalogSearchParams,
  useCatalogSearch,
  usePlatforms,
} from '../../hooks/useConsumerLibrary';
import { formatCount } from '../../utils/format';
import classes from './BrowseFilters.module.css';

export type BrowseOptions = {
  systemKey?: string;
  genre?: string;
  sortBy: NonNullable<ConsumerCatalogSearchParams['sortBy']>;
};
export const sortLabels = {
  relevance: 'Best match',
  name: 'Title (A-Z)',
  rating: 'Rating',
} as const;

interface BrowseFiltersProps {
  platforms: LibraryFacet[];
  genres: LibraryFacet[];
  total?: number;
  query?: string;
  applied: BrowseOptions;
  focusSort: boolean;
  onApply: (filters: BrowseOptions) => void;
}

interface Choice {
  value: string;
  name: string;
  shortName?: string | null;
}

function Choices({
  label,
  options,
  limit,
  selected,
  onChange,
  autoFocus,
}: {
  label: string;
  options: Choice[];
  limit: number;
  selected?: string;
  onChange: (value?: string) => void;
  autoFocus: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState('');
  const toggle = useRef<HTMLButtonElement>(null);
  const many = options.length > limit;
  const term = search.trim().toLowerCase();
  const visible = expanded
    ? options.filter(({ name, shortName }) =>
        `${name} ${shortName ?? ''}`.toLowerCase().includes(term),
      )
    : options.filter(({ value }, index) => index < limit || value === selected);
  const initial = visible.find((item) => item.value === selected) ?? visible[0];
  const plural = label === 'System' ? 'systems' : 'genres';
  if (!options.length && !selected) return null;
  return (
    <section aria-label={label}>
      <div className={classes.heading}>
        <h3 className="romd-card-title">{label}</h3>
        <button
          type="button"
          disabled={!selected}
          onClick={() => onChange()}
        >
          All {plural}
        </button>
      </div>
      {expanded && (
        <TextInput
          autoFocus
          data-controller-facet
          aria-label={`Find ${plural}`}
          type="search"
          placeholder={`Find ${plural}`}
          leftSection={<IconSearch size={16} />}
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
        />
      )}
      <div className={classes.options}>
        {visible.map((item) => (
          <button
            type="button"
            key={item.value}
            aria-pressed={item.value === selected}
            aria-label={item.name}
            title={item.name}
            data-autofocus={(autoFocus && item === initial) || undefined}
            onClick={() => onChange(item.value === selected ? undefined : item.value)}
          >
            <span>{item.shortName || item.name}</span>
            {item.value === selected && (
              <IconCheck
                size={17}
                aria-hidden
              />
            )}
          </button>
        ))}
      </div>
      {!visible.length && expanded && <span className="romd-metadata">No matching {plural}</span>}
      {many && (
        <button
          ref={toggle}
          type="button"
          className={classes.more}
          aria-expanded={expanded}
          onClick={() => {
            setSearch('');
            setExpanded(!expanded);
            if (expanded)
              requestAnimationFrame(() =>
                toggle.current?.scrollIntoView({
                  block: 'nearest',
                }),
              );
          }}
        >
          {expanded ? 'Show fewer' : `Show all ${options.length} ${plural}`}
        </button>
      )}
    </section>
  );
}

// The catalog has cursors, not a filtered total. Preview just the first page
// using the same query key as Browse so applying can reuse the results.
function ShowGames({
  draft,
  query,
  total,
  apply,
}: {
  draft: BrowseOptions;
  query?: string;
  total?: number;
  apply: () => void;
}) {
  const [settled] = useDebouncedValue(draft, romdMotion.durationMs.focus);
  const unfiltered = !draft.systemKey && !draft.genre && !query;
  const preview = useCatalogSearch(
    {
      ...settled,
      query,
    },
    {
      limit: 36,
      enabled: !unfiltered && draft === settled,
    },
  );
  const pages = draft === settled && !preview.isError ? preview.data?.pages : undefined;
  const count = unfiltered ? total : pages?.reduce((n, page) => n + page.items.length, 0);
  const more = !unfiltered && preview.hasNextPage;
  const label =
    count == null
      ? 'Show games'
      : count === 0
        ? 'No matches'
        : `Show ${formatCount(count)}${more ? '+' : ''} ${count === 1 && !more ? 'game' : 'games'}`;
  return (
    <Button
      size="md"
      radius="xl"
      flex={1}
      onClick={apply}
      disabled={count === 0}
      data-controller-action="apply-filters"
      aria-keyshortcuts="Meta+Enter Control+Enter"
    >
      <span aria-live="polite">{label}</span>
      <kbd
        className={classes.start}
        aria-hidden
      >
        Start
      </kbd>
    </Button>
  );
}

export function BrowseFilters({
  platforms,
  genres,
  total,
  query,
  applied,
  focusSort,
  onApply,
}: BrowseFiltersProps) {
  const [draft, setDraft] = useState(applied);
  const systems = usePlatforms('name', {
    limit: 100,
    enabled: platforms.length > 0,
  });
  const aliases = new Map(
    systems.data?.pages.flatMap((page) =>
      page.items.map(
        (system) =>
          [
            system.key,
            system.shortName,
          ] as const,
      ),
    ),
  );
  const sorts: BrowseOptions['sortBy'][] = query
    ? [
        'relevance',
        'name',
        'rating',
      ]
    : [
        'name',
        'rating',
      ];
  return (
    <>
      <div
        data-controller-filter-options
        className={classes.groups}
        onFocusCapture={(event) =>
          event.target.scrollIntoView?.({
            block: 'nearest',
            behavior: 'instant',
          })
        }
      >
        <Choices
          label="System"
          limit={10}
          selected={draft.systemKey}
          autoFocus={!focusSort}
          options={platforms.map(({ id, name }) => ({
            value: id,
            name,
            shortName: aliases.get(id),
          }))}
          onChange={(systemKey) =>
            setDraft({
              ...draft,
              systemKey,
            })
          }
        />
        <Choices
          label="Genre"
          limit={6}
          selected={draft.genre}
          autoFocus={!focusSort && !platforms.length}
          options={genres.map(({ name }) => ({
            value: name,
            name,
          }))}
          onChange={(genre) =>
            setDraft({
              ...draft,
              genre,
            })
          }
        />
        <section aria-label="Sort by">
          <h3 className="romd-card-title">Sort by</h3>
          <div className={classes.options}>
            {sorts.map((sortBy) => (
              <button
                type="button"
                key={sortBy}
                aria-pressed={draft.sortBy === sortBy}
                data-autofocus={
                  ((focusSort || (!platforms.length && !genres.length)) &&
                    applied.sortBy === sortBy) ||
                  undefined
                }
                onClick={() =>
                  setDraft({
                    ...draft,
                    sortBy,
                  })
                }
              >
                {sortLabels[sortBy]}
                {draft.sortBy === sortBy && (
                  <IconCheck
                    size={17}
                    aria-hidden
                  />
                )}
              </button>
            ))}
          </div>
        </section>
      </div>
      <div className={classes.commit}>
        <Button
          variant="default"
          size="md"
          radius="xl"
          onClick={() =>
            setDraft({
              sortBy: query ? 'relevance' : 'name',
            })
          }
        >
          Reset
        </Button>
        <ShowGames
          draft={draft}
          query={query}
          total={total}
          apply={() => onApply(draft)}
        />
      </div>
    </>
  );
}
