import {
  Alert,
  Badge,
  Button,
  Group,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconChevronRight, IconPackages, IconSearch } from '@tabler/icons-react';
import { Link, useSearchParams } from 'react-router';
import { SectionTabs } from '../../components/Workspace/SectionTabs';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import classes from './Bundles.module.css';
import { useBundles } from './useBundles';

export function CollectionViews({ bundles }: { bundles: boolean }) {
  return (
    <SectionTabs
      label="Collection views"
      current={bundles ? 'bundles' : 'collections'}
      items={[
        {
          id: 'collections',
          label: 'All collections',
          to: '/collections',
        },
        {
          id: 'bundles',
          label: 'Bundles',
          to: '/collections?view=bundles',
          icon: <IconPackages size={16} />,
        },
      ]}
    />
  );
}

export function BundleDirectory() {
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const query = useDebouncedValue(search.trim(), 250);
  const bundles = useBundles(query);
  const rows = bundles.data?.pages.flatMap((page) => page.items) ?? [];
  const loading = search.trim() !== query || bundles.isPending;
  return (
    <Stack
      gap="md"
      mt="md"
    >
      <Group
        gap="sm"
        justify="space-between"
      >
        <Text
          size="sm"
          c="dimmed"
        >
          Group collections once and reuse them across libraries.
        </Text>
        <TextInput
          aria-label="Find a bundle"
          placeholder="Find a bundle"
          value={search}
          maxLength={200}
          leftSection={<IconSearch size={16} />}
          onChange={(event) => {
            const next = new URLSearchParams(params);
            if (event.currentTarget.value) next.set('q', event.currentTarget.value);
            else next.delete('q');
            setParams(next, {
              replace: true,
              preventScrollReset: true,
            });
          }}
        />
      </Group>
      {loading ? (
        <Skeleton height={70} />
      ) : (
        <>
          {rows.length > 0 ? (
            <ul className={classes.directory}>
              {rows.map((row) => {
                const next = new URLSearchParams(params);
                next.set('bundle', row.id);
                return (
                  <li key={row.id}>
                    <Link
                      className={classes.bundle}
                      to={`?${next}`}
                      preventScrollReset
                    >
                      <span className={classes.symbol}>
                        <IconPackages size={24} />
                      </span>
                      <div className={classes.copy}>
                        <Group gap="xs">
                          <Text fw={600}>{row.name}</Text>
                          <Badge
                            variant="light"
                            size="xs"
                          >
                            Bundle
                          </Badge>
                        </Group>
                        <Text
                          size="sm"
                          c="dimmed"
                        >
                          {row.collectionCount}{' '}
                          {row.collectionCount === 1 ? 'collection' : 'collections'} ·{' '}
                          {row.gameCount.toLocaleString()} {row.gameCount === 1 ? 'game' : 'games'}{' '}
                          ·{' '}
                          {row.libraryCount
                            ? `Used by ${row.libraryCount} ${row.libraryCount === 1 ? 'library' : 'libraries'}`
                            : 'Unused'}
                        </Text>
                      </div>
                      <IconChevronRight size={18} />
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            !bundles.isError && (
              <Stack
                gap="xs"
                py="xl"
                align="center"
              >
                <Title
                  order={2}
                  className="romd-section-heading"
                >
                  {query ? 'No matching bundles' : 'No bundles yet'}
                </Title>
                {query ? (
                  <Button
                    variant="subtle"
                    onClick={() =>
                      setParams(
                        {
                          view: 'bundles',
                        },
                        {
                          replace: true,
                        },
                      )
                    }
                  >
                    Clear search
                  </Button>
                ) : (
                  <Text
                    size="sm"
                    c="dimmed"
                    ta="center"
                  >
                    Create a bundle here or select collections in All collections. Each library
                    keeps its own limits and shelves.
                  </Text>
                )}
              </Stack>
            )
          )}
          {bundles.isError ? (
            <Alert color="red">
              Could not load {bundles.isFetchNextPageError ? 'more bundles' : 'bundles'}.{' '}
              <Button
                size="compact-sm"
                variant="subtle"
                onClick={() =>
                  void (bundles.isFetchNextPageError ? bundles.fetchNextPage() : bundles.refetch())
                }
              >
                Retry
              </Button>
            </Alert>
          ) : (
            bundles.hasNextPage && (
              <Button
                variant="subtle"
                loading={bundles.isFetchingNextPage}
                onClick={() => void bundles.fetchNextPage()}
              >
                Load more bundles
              </Button>
            )
          )}
        </>
      )}
    </Stack>
  );
}
