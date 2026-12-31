import { Button, Checkbox, Group, SegmentedControl, Stack, Text, TextInput } from '@mantine/core';
import type { CollectionSummary } from '@romd/admin-api-client';
import { IconSearch, IconStack2 } from '@tabler/icons-react';
import { useId, useState } from 'react';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import classes from './Bundles.module.css';
import { collectionBehaviorLabel } from './collectionBehavior';

const pageSize = 32;
const memberLimit = 500;

export function BundleMembers({
  collections,
  ids,
  onChange,
}: {
  collections: CollectionSummary[];
  ids: string[];
  onChange: (ids: string[]) => void;
}) {
  const prefix = useId();
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const selected = new Set(ids);
  const query = search.trim().toLocaleLowerCase();
  const matches = collections.filter(
    (item) =>
      (!selectedOnly || selected.has(item.id)) &&
      (!query || item.name.toLocaleLowerCase().includes(query)),
  );
  return (
    <Stack gap="xs">
      <Group
        gap="xs"
        justify="space-between"
      >
        <TextInput
          className={classes.search}
          leftSection={<IconSearch size={16} />}
          aria-label="Find collections for this bundle"
          placeholder="Search collections"
          value={search}
          onChange={(event) => {
            setSearch(event.currentTarget.value);
            setLimit(pageSize);
          }}
        />
        <SegmentedControl
          size="xs"
          aria-label="Collections in this bundle"
          value={selectedOnly ? 'selected' : 'all'}
          onChange={(value) => {
            setSelectedOnly(value === 'selected');
            setSearch('');
            setLimit(pageSize);
          }}
          data={[
            {
              label: 'All',
              value: 'all',
            },
            {
              label: `Selected (${ids.length})`,
              value: 'selected',
            },
          ]}
        />
      </Group>
      {selected.size >= memberLimit && (
        <Text
          size="sm"
          role="status"
        >
          A bundle can hold up to 500 collections.
        </Text>
      )}
      <div
        className={classes.members}
        key={`${selectedOnly}:${search}`}
      >
        {matches.slice(0, limit).map((item) => {
          const checked = selected.has(item.id);
          return (
            <label
              key={item.id}
              htmlFor={`${prefix}-${item.id}`}
              className={classes.member}
              data-checked={checked || undefined}
            >
              <Checkbox
                id={`${prefix}-${item.id}`}
                aria-label={item.name}
                checked={checked}
                disabled={!checked && selected.size >= memberLimit}
                onChange={() =>
                  onChange(
                    checked
                      ? ids.filter((id) => id !== item.id)
                      : [
                          ...ids,
                          item.id,
                        ],
                  )
                }
              />
              {item.coverUrl ? (
                <img
                  alt=""
                  src={item.coverUrl}
                  loading="lazy"
                  className={classes.cover}
                />
              ) : (
                <span className={classes.cover}>
                  <IconStack2 size={17} />
                </span>
              )}
              <div className={classes.copy}>
                <Text
                  size="sm"
                  fw={600}
                >
                  {item.name}
                </Text>
                <Text
                  size="xs"
                  c="dimmed"
                >
                  {item.isSystem ? 'System' : collectionBehaviorLabel(item.behavior)} ·{' '}
                  {(item.itemCount ?? 0).toLocaleString()} {item.itemCount === 1 ? 'game' : 'games'}
                </Text>
              </div>
            </label>
          );
        })}
        {matches.length === 0 ? (
          <Text
            size="sm"
            c="dimmed"
            p="md"
          >
            {query
              ? 'No collections match this search.'
              : selectedOnly
                ? 'Choose collections from All.'
                : 'Create a collection before building a bundle.'}
          </Text>
        ) : (
          matches.length > limit && (
            <Button
              {...workspaceActionProps}
              variant="subtle"
              onClick={() => setLimit(limit + pageSize)}
            >
              Show more collections
            </Button>
          )
        )}
      </div>
    </Stack>
  );
}
