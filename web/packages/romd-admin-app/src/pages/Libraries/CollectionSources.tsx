import { ActionIcon, Alert, Button, Checkbox, Group, Stack, Text, TextInput } from '@mantine/core';
import { IconPlus, IconSearch, IconStack2, IconX } from '@tabler/icons-react';
import { useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { collectionBehaviorLabel } from '../Collections/collectionBehavior';
import classes from './Libraries.module.css';
import { SourceCards } from './SourceCards';

export function CollectionSources({
  value,
  onChange,
  shelves,
  libraryId,
  libraryName,
  inheriting,
  dirty,
  eligible,
  unavailable = [],
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  shelves?: string[] | null;
  libraryId?: string;
  libraryName?: string;
  dirty?: boolean;
  inheriting?: boolean;
  eligible?: Record<string, number> | null;
  unavailable?: string[];
}) {
  const prefix = useId();
  const query = useCollections();
  const [search, setSearch] = useState('');
  const [params, setParams] = useSearchParams();
  const create = () => {
    const next = new URLSearchParams(params);
    for (const key of Array.from(next.keys())) {
      if (key.startsWith('choice') || key === 'choose' || key === 'picks') next.delete(key);
    }
    next.set('tab', 'picks');
    next.set('from', 'sources');
    next.set('create', '1');
    setParams(next, {
      state: {
        pickLibraryName: libraryName,
      },
    });
  };
  const [expanded, setExpanded] = useState(!value.length || params.get('choose') === '1');
  const byId = new Map(
    query.data?.map((c) => [
      c.id,
      c,
    ]),
  );
  const candidates = (query.data ?? []).filter((c) =>
    `${c.name} ${c.systemKey ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()),
  );
  const toggle = (id: string) =>
    onChange(
      value.includes(id)
        ? value.filter((item) => item !== id)
        : [
            ...value,
            id,
          ],
    );
  return (
    <Stack gap="xs">
      <Group
        justify="space-between"
        gap="xs"
      >
        <Text
          size="sm"
          fw={600}
          aria-live="polite"
        >
          Collections · {value.length} selected
        </Text>
        <Group gap="xs">
          <Button
            type="button"
            variant="subtle"
            size="compact-sm"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? 'Done choosing' : libraryId ? 'Add collection' : 'Choose collections'}
          </Button>
          {libraryId && (
            <Button
              type="button"
              size="compact-sm"
              variant="light"
              leftSection={<IconPlus size={15} />}
              disabled={dirty || value.length + unavailable.length >= 500}
              onClick={create}
            >
              Create collection
            </Button>
          )}
        </Group>
      </Group>
      {libraryId && dirty && (
        <Text
          size="xs"
          c="dimmed"
        >
          Save or discard your draft edits before creating a collection.
        </Text>
      )}
      {!libraryId && (
        <Text
          size="xs"
          c="dimmed"
        >
          Choose which collections to display separately in Shelves.
        </Text>
      )}
      {query.isError && (
        <Alert color="red">
          Collections could not be loaded.{' '}
          <Button
            type="button"
            variant="subtle"
            onClick={() => query.refetch()}
          >
            Retry
          </Button>
        </Alert>
      )}
      {expanded && (
        <>
          <TextInput
            type="search"
            placeholder="Find a collection"
            aria-label="Search game sources"
            leftSection={<IconSearch size={16} />}
            value={search}
            onChange={(e) => setSearch(e.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
          />
          <fieldset
            className={classes.sourceList}
            aria-label="Use collections for games"
          >
            {query.isPending ? (
              <Text
                size="sm"
                p="xs"
              >
                Loading collections…
              </Text>
            ) : (
              !query.isError &&
              !candidates.length && (
                <Text
                  size="sm"
                  p="xs"
                >
                  {search ? 'No matching collections.' : 'Create a collection to get started.'}
                </Text>
              )
            )}
            {candidates.map((c) => (
              <label
                htmlFor={prefix + c.id}
                className={classes.sourceRow}
                key={c.id}
              >
                <Checkbox
                  id={prefix + c.id}
                  aria-label={c.name}
                  checked={value.includes(c.id)}
                  disabled={
                    !value.includes(c.id) &&
                    (unavailable.includes(c.id) || value.length + unavailable.length >= 500)
                  }
                  onChange={() => toggle(c.id)}
                />
                {c.coverUrl ? (
                  <img
                    src={c.coverUrl}
                    className={classes.sourceArt}
                    alt=""
                  />
                ) : (
                  <IconStack2
                    size={19}
                    aria-hidden
                  />
                )}
                <Text
                  size="sm"
                  className={classes.sourceName}
                >
                  {c.name}
                </Text>
                <Text
                  size="xs"
                  c="dimmed"
                >
                  {c.isSystem ? 'System' : collectionBehaviorLabel(c.behavior)} · {c.itemCount ?? 0}{' '}
                  {c.itemCount === 1 ? 'game' : 'games'}
                </Text>
              </label>
            ))}
          </fieldset>
        </>
      )}
      {libraryId && value.length > 0 && (
        <SourceCards
          ids={value}
          byId={byId}
          loading={query.isPending}
          remove={toggle}
          libraryName={libraryName}
          libraryId={libraryId}
          dirty={dirty}
          inheriting={inheriting}
          eligible={eligible}
        />
      )}
      {!libraryId && value.length > 0 && (!expanded || search.trim()) && (
        <ul
          className={classes.sourceList}
          aria-label="Selected game sources"
        >
          {value.map((id) => {
            const c = byId.get(id);
            const name = c?.name ?? (query.isPending ? 'Loading…' : 'Unavailable collection');
            return (
              <li
                key={id}
                className={classes.sourceRow}
              >
                {c?.coverUrl ? (
                  <img
                    src={c.coverUrl}
                    className={classes.sourceArt}
                    alt=""
                  />
                ) : (
                  <IconStack2
                    size={19}
                    aria-hidden
                  />
                )}
                <Text
                  className={classes.sourceName}
                  size="sm"
                >
                  {name}
                </Text>
                <Text
                  size="xs"
                  c="dimmed"
                >
                  {c?.itemCount ?? '—'} {c?.itemCount === 1 ? 'game' : 'games'}
                  {shelves?.includes(id) && ' · Also a shelf'}
                </Text>
                <ActionIcon
                  type="button"
                  variant="subtle"
                  color="gray"
                  aria-label={`Remove ${name} as a game source`}
                  onClick={() => toggle(id)}
                >
                  <IconX size={15} />
                </ActionIcon>
              </li>
            );
          })}
        </ul>
      )}
      {value.length === 0 && (
        <Text
          size="sm"
          c="dimmed"
        >
          New sources supply games only. You can show them as shelves after saving.
        </Text>
      )}
      {value.length >= 500 && <Text size="xs">You can choose up to 500 collections.</Text>}
    </Stack>
  );
}
