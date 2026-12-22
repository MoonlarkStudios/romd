import { Button, Group } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { useEffect, useRef } from 'react';
import type { useCatalogSearch } from '../../hooks/useConsumerLibrary';
import { StatusState } from '../status/StatusState';

interface LoadMoreGamesProps
  extends Pick<
    ReturnType<typeof useCatalogSearch>,
    'fetchNextPage' | 'isFetching' | 'isFetchingNextPage' | 'isFetchNextPageError'
  > {
  loadedPages: number;
}

/** Loads the next page as the end of the list approaches. The button covers what scrolling can't. */
export function LoadMoreGames({
  loadedPages,
  fetchNextPage,
  isFetching,
  isFetchingNextPage,
  isFetchNextPageError,
}: LoadMoreGamesProps) {
  const end = useRef<HTMLDivElement>(null);
  const waiting = !isFetching && !isFetchNextPageError;

  // Observing again after each page reports the position again, so a page too short to
  // push the end out of range is followed by the next one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a fast page can finish without a render in between, so the page count restarts this
  useEffect(() => {
    if (!waiting || !end.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void fetchNextPage();
      },
      {
        // Start one screen early so games are usually ready before they are reached.
        rootMargin: '0px 0px 100% 0px',
      },
    );
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [
    waiting,
    loadedPages,
    fetchNextPage,
  ]);

  if (isFetchNextPageError)
    return (
      <StatusState
        kind="error"
        message="More games could not be loaded."
        onRetry={() => void fetchNextPage()}
        retrying={isFetchingNextPage}
      />
    );
  return (
    <Group
      ref={end}
      justify="center"
    >
      <Button
        leftSection={<IconRefresh size={16} />}
        onClick={() => void fetchNextPage()}
        loading={isFetchingNextPage}
        variant="light"
      >
        Load more
      </Button>
    </Group>
  );
}
