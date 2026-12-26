import { Button, Drawer } from '@mantine/core';
import { romdMotion } from '@romd/foundation';
import { IconAdjustmentsHorizontal, IconCheck, IconChevronDown } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import classes from './Browse.module.css';
import filterClasses from './BrowseFilters.module.css';

export type FilterPanel = 'filters' | 'sort';

export function SortButton({
  label,
  expanded,
  onClick,
}: {
  label: string;
  expanded: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={classes.sort}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      onClick={onClick}
    >
      <span>Sort by</span> {label}{' '}
      <IconChevronDown
        size={16}
        aria-hidden
      />
    </button>
  );
}

export function FilterButton({
  active,
  expanded,
  onClick,
}: {
  active: string[];
  expanded: boolean;
  onClick: () => void;
}) {
  const filterLabel = active.length ? `Filters (${active.length})` : 'Filters';
  return (
    <button
      type="button"
      className={classes.filters}
      aria-label={filterLabel}
      title={active.length ? active.join(' · ') : 'Filters'}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-keyshortcuts="F"
      data-controller-action="filters"
      onClick={onClick}
    >
      <span className={classes.disc}>
        <IconAdjustmentsHorizontal
          size={24}
          aria-hidden
        />
        {active.length > 0 && <span className={classes.badge}>{active.length}</span>}
      </span>
      Filters
    </button>
  );
}

export function FilterDrawer({
  opened,
  onClose,
  onExit,
  children,
}: {
  opened: boolean;
  onClose: () => void;
  onExit: () => void;
  children: ReactNode;
}) {
  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      onExitTransitionEnd={onExit}
      title={
        <span className={`romd-section-heading ${filterClasses.title}`}>
          <IconAdjustmentsHorizontal
            size={24}
            aria-hidden
          />
          Filter &amp; sort
        </span>
      }
      position="left"
      size="min(24.25rem, 100vw)"
      classNames={{
        content: filterClasses.drawer,
        header: filterClasses.header,
        body: filterClasses.body,
      }}
      closeButtonProps={{
        'aria-label': 'Close filters',
      }}
      overlayProps={{
        backgroundOpacity: 0.5,
        blur: 2,
      }}
      transitionProps={{
        duration: romdMotion.durationMs.screen,
        timingFunction: romdMotion.easing.emphasized,
      }}
    >
      {children}
    </Drawer>
  );
}

export function FilterOptions({ children }: { children: ReactNode }) {
  return (
    <div
      data-controller-filter-options
      className={filterClasses.groups}
      onFocusCapture={(event) =>
        event.target.scrollIntoView?.({
          block: 'nearest',
          behavior: 'instant',
        })
      }
    >
      {children}
    </div>
  );
}

export interface FilterOption<T extends string = string> {
  value: T;
  label: string;
}

export function FilterChoices<T extends string>({
  label,
  options,
  selected,
  initial,
  onSelect,
}: {
  label: string;
  options: readonly FilterOption<T>[];
  selected: T;
  initial?: string;
  onSelect: (value: T) => void;
}) {
  return (
    <section aria-label={label}>
      <h3 className="romd-card-title">{label}</h3>
      <div className={filterClasses.options}>
        {options.map(({ value, label }) => (
          <button
            type="button"
            key={value}
            aria-pressed={selected === value}
            data-autofocus={initial === value || undefined}
            onClick={() => onSelect(value)}
          >
            {label}
            {selected === value && (
              <IconCheck
                size={17}
                aria-hidden
              />
            )}
          </button>
        ))}
      </div>
    </section>
  );
}

export function ApplyFilters({
  label,
  apply,
  disabled,
}: {
  label: string;
  apply: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      size="md"
      radius="xl"
      flex={1}
      onClick={apply}
      disabled={disabled}
      data-controller-action="apply-filters"
      aria-keyshortcuts="Meta+Enter Control+Enter"
    >
      <span aria-live="polite">{label}</span>
      <kbd
        className={filterClasses.start}
        aria-hidden
      >
        Start
      </kbd>
    </Button>
  );
}
