import {
  ActionIcon,
  Button,
  CloseButton,
  Group,
  Loader,
  Pill,
  Select,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { IconLayoutGrid, IconList, IconSearch } from '@tabler/icons-react';
import type { Ref } from 'react';
import classes from './Catalog.module.css';
import type { CatalogView } from './CatalogGrid';

export function compactSystemName(system: { shortName: string; name: string }) {
  return system.shortName?.toUpperCase() || system.name;
}

export function GameSystemFilter({
  choices,
  value,
  onChange,
  loading,
  failed,
  compact,
  className,
}: {
  choices: {
    key: string;
    name: string;
    shortName: string;
  }[];
  value?: string;
  onChange: (value: string | null) => void;
  loading: boolean;
  failed: boolean;
  compact?: boolean;
  className?: string;
}) {
  const aliases = new Map(
    choices.map((s) => [
      s.key,
      `${s.key} ${s.shortName} ${s.name}`.toLocaleLowerCase(),
    ]),
  );
  return (
    <Select
      className={className}
      label="System"
      placeholder="All systems"
      data={choices.map((s) => ({
        value: s.key,
        label: compact && value === s.key ? compactSystemName(s) : s.name,
      }))}
      filter={({ options, search }) =>
        options.filter(
          (o) => 'value' in o && aliases.get(o.value)?.includes(search.trim().toLocaleLowerCase()),
        )
      }
      value={value ?? null}
      onChange={onChange}
      disabled={loading}
      error={failed ? 'Could not load systems' : undefined}
      nothingFoundMessage="No matching systems"
      clearable
      searchable
    />
  );
}

export function GameSearch({
  value,
  onChange,
  busy,
  inputRef,
  disabled,
  label = 'Search titles',
  placeholder = 'Search by title name…',
}: {
  value: string;
  onChange: (value: string) => void;
  busy: boolean;
  inputRef?: Ref<HTMLInputElement>;
  disabled?: boolean;
  label?: string;
  placeholder?: string;
}) {
  return (
    <TextInput
      className={classes.search}
      label={label}
      ref={inputRef}
      disabled={disabled}
      placeholder={placeholder}
      rightSection={
        value ? (
          <CloseButton
            aria-label="Clear search"
            disabled={disabled}
            onClick={() => onChange('')}
            size="sm"
          />
        ) : null
      }
      leftSection={
        busy ? (
          <Loader
            size="xs"
            aria-label="Updating titles"
          />
        ) : (
          <IconSearch size={17} />
        )
      }
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  );
}

export function GameLayoutControl({
  view,
  setView,
  label = 'Catalog layout',
}: {
  view: CatalogView;
  setView: (value: CatalogView) => void;
  label?: string;
}) {
  return (
    <Group
      gap={2}
      role="group"
      aria-label={label}
    >
      <Tooltip label="List">
        <ActionIcon
          aria-label="List view"
          aria-pressed={view === 'list'}
          variant={view === 'list' ? 'light' : 'subtle'}
          color={view === 'list' ? undefined : 'gray'}
          onClick={() => setView('list')}
        >
          <IconList size={18} />
        </ActionIcon>
      </Tooltip>
      <Tooltip label="Grid">
        <ActionIcon
          aria-label="Grid view"
          aria-pressed={view === 'grid'}
          variant={view === 'grid' ? 'light' : 'subtle'}
          color={view === 'grid' ? undefined : 'gray'}
          onClick={() => setView('grid')}
        >
          <IconLayoutGrid size={18} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}

export function GameFilterPills({
  items,
  clear,
}: {
  items: {
    key: string;
    label: string;
    remove: () => void;
  }[];
  clear: () => void;
}) {
  return items.length ? (
    <Group gap="xs">
      {items.map((item) => (
        <Pill
          key={item.key}
          withRemoveButton
          removeButtonProps={{
            'aria-label': `Remove ${item.label}`,
            'aria-hidden': false,
            tabIndex: 0,
          }}
          onRemove={item.remove}
        >
          {item.label}
        </Pill>
      ))}
      <Button
        variant="subtle"
        color="gray"
        size="compact-xs"
        onClick={clear}
      >
        Clear filters
      </Button>
    </Group>
  ) : null;
}
