import { Button, TextInput } from '@mantine/core';
import { IconSearch, IconX } from '@tabler/icons-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { formatCount } from '../../utils/format';
import { control } from '../navigation/navigationActions';
import { StatusState } from '../status/StatusState';
import classes from './Browse.module.css';
import filterClasses from './BrowseFilters.module.css';
import {
  ApplyFilters,
  FilterButton,
  FilterChoices,
  FilterDrawer,
  type FilterOption,
  FilterOptions,
  type FilterPanel,
  SortButton,
} from './FilterControls';

export interface DirectoryFilters {
  query: string;
  facet: string;
  sort: string;
}

interface DirectoryProps {
  title: 'Collections' | 'Consoles';
  filters: DirectoryFilters;
  onApply: (next: DirectoryFilters) => void;
  facet: {
    label: string;
    options: readonly FilterOption[];
  };
  sorts: readonly FilterOption[];
  count?: number;
  total?: number;
  hasMore?: boolean;
  views?: ReactNode;
  children: ReactNode;
}

function sameFilters(a: DirectoryFilters, b: DirectoryFilters) {
  return a.query === b.query && a.facet === b.facet && a.sort === b.sort;
}

function resetFilters(sorts: DirectoryProps['sorts']): DirectoryFilters {
  return {
    query: '',
    facet: '',
    sort: sorts[0].value,
  };
}

function DirectoryOptions({
  title,
  filters,
  facet,
  sorts,
  onApply,
  focusSort,
}: Pick<DirectoryProps, 'title' | 'filters' | 'facet' | 'sorts' | 'onApply'> & {
  focusSort: boolean;
}) {
  const [draft, setDraft] = useState(filters);
  const name = title.toLowerCase();
  const initial =
    facet.options.find((option) => option.value === filters.facet) ?? facet.options[0];
  const apply = () =>
    onApply({
      ...draft,
      query: draft.query.trim(),
    });
  return (
    <>
      <FilterOptions>
        <TextInput
          mt="lg"
          data-controller-facet
          aria-label={`Search ${name}`}
          placeholder={`Search ${name}`}
          type="search"
          leftSection={<IconSearch size={16} />}
          value={draft.query}
          onChange={(event) =>
            setDraft({
              ...draft,
              query: event.currentTarget.value,
            })
          }
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.nativeEvent.isComposing &&
              !event.ctrlKey &&
              !event.metaKey
            ) {
              event.preventDefault();
              apply();
            }
          }}
        />
        {initial && (
          <FilterChoices
            label={facet.label}
            options={facet.options}
            selected={draft.facet}
            initial={focusSort ? undefined : initial.value}
            onSelect={(value) =>
              setDraft({
                ...draft,
                facet: draft.facet === value ? '' : value,
              })
            }
          />
        )}
        <FilterChoices
          label="Sort by"
          options={sorts}
          selected={draft.sort}
          initial={focusSort || !initial ? filters.sort : undefined}
          onSelect={(sort) =>
            setDraft({
              ...draft,
              sort,
            })
          }
        />
      </FilterOptions>
      <div className={filterClasses.commit}>
        <Button
          variant="default"
          size="md"
          radius="xl"
          onClick={() => setDraft(resetFilters(sorts))}
        >
          Reset
        </Button>
        <ApplyFilters
          label={`Show ${name}`}
          apply={apply}
        />
      </div>
    </>
  );
}

export function Directory({
  title,
  filters,
  onApply,
  facet,
  sorts,
  count,
  total,
  hasMore,
  views,
  children,
}: DirectoryProps) {
  const [panel, setPanel] = useState<FilterPanel>();
  const applied = useRef<DirectoryFilters | undefined>(undefined);
  const [focusResults, setFocusResults] = useState<DirectoryFilters>();
  const container = useRef<HTMLDivElement>(null);
  const sort = sorts.find((option) => option.value === filters.sort) ?? sorts[0];
  const selected =
    facet.options.find((option) => option.value === filters.facet)?.label ?? filters.facet;
  const active = [
    filters.query,
    selected,
  ].filter(Boolean);
  const clear = (next: DirectoryFilters) => {
    onApply(next);
    setFocusResults(next);
  };

  // The drawer returns focus on close. Let it finish before choosing a new card,
  // and wait for server-sorted results when the query changes.
  useEffect(() => {
    if (!focusResults || !sameFilters(focusResults, filters) || count === undefined) return;
    setFocusResults(undefined);
    const first = container.current?.querySelector<HTMLElement>('[data-controller-default]');
    (first ?? control('filters'))?.focus({
      preventScroll: true,
    });
    if (window.scrollY) window.scrollTo(0, 0);
  }, [
    focusResults,
    filters,
    count,
  ]);

  return (
    <div className={classes.browse}>
      <div className={classes.toolbar}>
        <div className={classes.heading}>
          <h1 className="romd-page-heading">{title}</h1>
          {count != null && (
            <output
              className={classes.count}
              aria-label={title}
            >
              {formatCount(count)}
              {total != null && count !== total ? ` of ${formatCount(total)}` : ''}
              {hasMore ? '+' : ''}
            </output>
          )}
        </div>
        {active.length > 0 && (
          <div className={classes.chips}>
            {filters.query && (
              <button
                type="button"
                aria-label={`Clear search for ${filters.query}`}
                title={filters.query}
                onClick={() =>
                  clear({
                    ...filters,
                    query: '',
                  })
                }
              >
                <span>“{filters.query}”</span>
                <IconX
                  size={15}
                  aria-hidden
                />
              </button>
            )}
            {selected && (
              <button
                type="button"
                aria-label={`Remove ${selected}`}
                title={selected}
                onClick={() =>
                  clear({
                    ...filters,
                    facet: '',
                  })
                }
              >
                <span>{selected}</span>
                <IconX
                  size={15}
                  aria-hidden
                />
              </button>
            )}
            {active.length > 1 && (
              <button
                type="button"
                className={classes.clear}
                onClick={() => clear(resetFilters(sorts))}
              >
                Clear all
              </button>
            )}
          </div>
        )}
        <SortButton
          label={sort.label}
          expanded={panel === 'sort'}
          onClick={() => setPanel('sort')}
        />
        {views && <div className={classes.views}>{views}</div>}
      </div>
      <FilterButton
        active={active}
        expanded={panel === 'filters'}
        onClick={() => setPanel('filters')}
      />
      <FilterDrawer
        opened={!!panel}
        onClose={() => setPanel(undefined)}
        onExit={() => {
          setFocusResults(applied.current);
          applied.current = undefined;
        }}
      >
        <DirectoryOptions
          title={title}
          filters={filters}
          sorts={sorts}
          facet={facet}
          focusSort={panel === 'sort'}
          onApply={(next) => {
            setPanel(undefined);
            if (sameFilters(next, filters)) return;
            applied.current = next;
            onApply(next);
          }}
        />
      </FilterDrawer>
      <div
        className={classes.content}
        data-directory-results
        ref={container}
      >
        {count === 0 && total != null && total > 0 && !hasMore ? (
          <StatusState
            kind="empty"
            title={`No matching ${title.toLowerCase()}`}
            action={
              <Button
                variant="light"
                data-controller-default
                onClick={() =>
                  clear({
                    query: '',
                    facet: '',
                    sort: filters.sort,
                  })
                }
              >
                Show all {title.toLowerCase()}
              </Button>
            }
          />
        ) : (
          children
        )}
      </div>
    </div>
  );
}
