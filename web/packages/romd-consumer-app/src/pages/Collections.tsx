import { Button, CloseButton, Group, Select, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useNavigationType, useSearchParams } from 'react-router';
import { CollectionCards } from '../components/library/CollectionCards';
import { PosterGridSkeleton } from '../components/library/PosterGridSkeleton';
import { StatusState } from '../components/status/StatusState';
import { useCollections } from '../hooks/useConsumerLibrary';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export function Collections() {
  useDocumentTitle('Collections');
  const [params, setParams] = useSearchParams();
  const navigation = useNavigationType();
  const urlQuery = params.get('q') ?? '';
  // Router transitions can lag behind fast typing. Keep the input synchronous.
  const [query, setQuery] = useState(urlQuery);
  useEffect(() => {
    if (navigation !== 'REPLACE') setQuery(urlQuery);
  }, [
    navigation,
    urlQuery,
  ]);
  const featured = params.get('featured') === '1';
  const alphabetical = params.get('sort') === 'name';
  const update = (key: string, value: string) => {
    if (key === 'q') setQuery(value);
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, {
      replace: true,
    });
  };
  const result = useCollections();
  const all = result.data ?? [];
  const terms = fold(query).split(' ');
  const visible = all.filter((c) => {
    if (featured && c.isFeatured === false) return false;
    const text = fold(
      [
        c.name,
        c.description,
        c.system?.name,
        c.system?.compactLabel,
      ].join(' '),
    );
    return terms.every((term) => text.includes(term));
  });
  if (alphabetical)
    visible.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, {
        numeric: true,
      }),
    );
  return (
    <Stack gap="xl">
      <Group
        gap="md"
        align="baseline"
      >
        <Title
          order={1}
          className="romd-page-heading"
        >
          Collections
        </Title>
        {result.data && (
          <Text
            className="romd-metadata"
            role="status"
          >
            {visible.length !== all.length && `${visible.length} of `}
            {all.length === 1 ? '1 collection' : `${all.length} collections`}
          </Text>
        )}
      </Group>
      <Group
        component="search"
        gap="sm"
      >
        <TextInput
          type="search"
          aria-label="Search collections"
          placeholder="Search collections"
          value={query}
          style={{
            flex: '1 1 18rem',
          }}
          onChange={(e) => update('q', e.currentTarget.value)}
          leftSection={<IconSearch size={18} />}
          rightSection={
            query && (
              <CloseButton
                aria-label="Clear search"
                onClick={() => update('q', '')}
              />
            )
          }
        />
        <Button
          variant={featured ? 'filled' : 'default'}
          aria-pressed={featured}
          onClick={() => update('featured', featured ? '' : '1')}
        >
          Featured
        </Button>
        <Select
          aria-label="Sort collections"
          value={alphabetical ? 'name' : 'curator'}
          allowDeselect={false}
          style={{
            flex: '0 1 11rem',
          }}
          data={[
            {
              value: 'curator',
              label: 'Curator order',
            },
            {
              value: 'name',
              label: 'Name A–Z',
            },
          ]}
          onChange={(v) => update('sort', v === 'name' ? 'name' : '')}
        />
      </Group>
      {result.isLoading ? (
        <StatusState
          kind="loading"
          label="Loading collections"
          skeleton={<PosterGridSkeleton />}
        />
      ) : result.isError ? (
        <StatusState
          kind="error"
          message="Your collections could not be loaded."
          onRetry={() => void result.refetch()}
          retrying={result.isRefetching}
        />
      ) : !all.length ? (
        <StatusState
          kind="empty"
          title="No collections yet"
          message="Collections will appear here as they’re added to your library."
        />
      ) : !visible.length ? (
        <StatusState
          kind="empty"
          title="No matching collections"
          action={
            <Button
              variant="light"
              onClick={() => {
                setQuery('');
                setParams(
                  {},
                  {
                    replace: true,
                  },
                );
              }}
            >
              Show all collections
            </Button>
          }
        />
      ) : (
        <CollectionCards collections={visible} />
      )}
    </Stack>
  );
}
