import { Button, Center, Stack, Text, Title, VisuallyHidden } from '@mantine/core';
import { type LibraryChoice, listConsumerLibraries } from '@romd/consumer-api-client';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { enterLibrary, rememberChoice, savedChoice } from '../api/librarySelection';
import { StatusState } from '../components/status/StatusState';
import { LibraryPublicationObserver } from '../hooks/useLibraryRefresh';
import { QueryProvider } from '../providers/QueryProvider';
import { useAuth } from './AuthContext';

interface Selection {
  current: LibraryChoice;
  choices: LibraryChoice[];
  select: (id: string) => void;
  refresh: () => void;
  more?: () => void;
  loadingMore: boolean;
}

const LibraryContext = createContext<Selection | null>(null);
export function useLibrarySelection() {
  return useContext(LibraryContext);
}

export function LibraryRoute({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return user ? (
    <LibrarySession
      key={user.id}
      accountId={user.id}
    >
      {children}
    </LibrarySession>
  ) : null;
}

export function LibrarySession({
  accountId,
  children,
}: {
  accountId: string;
  children: ReactNode;
}) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const playing = location.pathname.endsWith('/play');
  const directory = useInfiniteQuery({
    queryKey: [
      'library-directory',
      accountId,
      playing,
    ],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const response = await listConsumerLibraries({
        query: {
          cursor: pageParam,
        },
        signal,
      });
      if (!response.data) throw new Error('Could not load libraries.');
      return response.data;
    },
    getNextPageParam: (last) => last.choices.nextCursor ?? undefined,
    refetchOnWindowFocus: !playing,
    refetchOnReconnect: !playing,
    refetchOnMount: 'always',
    gcTime: 0,
    staleTime: 0,
  });
  const first = directory.data?.pages[0];
  const choices = directory.data?.pages.flatMap((page) => page.choices.items) ?? [];
  const key = first ? `romd.library.${first.serverInstanceId}.${accountId}` : '';
  const [entered, setEntered] = useState<{
    key: string;
    id: string;
  }>();
  const remembered = key && (entered?.key === key ? entered.id : savedChoice(key));
  const current = remembered
    ? choices.find((item) => item.id === remembered)
    : (choices.find((item) => item.isStarting) ?? (choices.length === 1 ? choices[0] : undefined));
  const [switching, setSwitching] = useState(false);
  const [failedChoice, setFailedChoice] = useState<string>();
  const needsNext = Boolean(remembered && !current && directory.hasNextPage);
  const { fetchNextPage, isFetching, isError, refetch } = directory;

  useEffect(() => {
    if (needsNext && !isFetching && !isError) void fetchNextPage();
  }, [
    needsNext,
    isFetching,
    isError,
    fetchNextPage,
  ]);

  useLayoutEffect(() => {
    if (!key || !current || switching) return;
    if (entered?.key !== key || entered.id !== current.id) {
      rememberChoice(key, current.id);
      setEntered({
        key,
        id: current.id,
      });
    }
  }, [
    key,
    current,
    switching,
    entered,
  ]);

  function refresh() {
    if (!isFetching) void refetch();
  }

  async function select(id: string) {
    if (switching || (current && id === current.id)) return;
    setSwitching(true);
    setFailedChoice(undefined);
    const result = await refetch();
    if (result.isError || result.data?.pages[0].serverInstanceId !== first?.serverInstanceId) {
      setFailedChoice(id);
    } else if (
      result.data?.pages.some((page) => page.choices.items.some((item) => item.id === id))
    ) {
      await navigate('/', {
        replace: true,
      });
      rememberChoice(key, id);
      setEntered({
        key,
        id,
      });
      window.scrollTo(0, 0);
    } else if (
      current &&
      result.data?.pages.some((page) => page.choices.items.some((item) => item.id === current.id))
    ) {
      setFailedChoice(id);
    }
    setSwitching(false);
  }

  const signOut = (
    <Button
      variant="subtle"
      onClick={() => void logout()}
    >
      Sign out
    </Button>
  );
  if (failedChoice || (isError && !current)) {
    return (
      <StatusState
        kind="error"
        message={failedChoice ? 'Couldn’t open that library.' : 'Couldn’t load your libraries.'}
        onRetry={() => (failedChoice ? void select(failedChoice) : refresh())}
        action={
          failedChoice && current ? (
            <Button
              variant="subtle"
              onClick={async () => {
                const result = await refetch();
                if (!result.isError) setFailedChoice(undefined);
              }}
            >
              Return to {current.name}
            </Button>
          ) : (
            signOut
          )
        }
      />
    );
  }
  if (
    !first ||
    switching ||
    needsNext ||
    (current && (entered?.key !== key || entered.id !== current.id))
  ) {
    return (
      <StatusState
        kind="loading"
        label={switching ? 'Opening library' : 'Loading libraries'}
      />
    );
  }
  if (!current) {
    return (
      <Center
        mih="100dvh"
        p="lg"
      >
        <Stack
          maw={420}
          align="stretch"
          gap="md"
        >
          <Title
            order={1}
            size="h2"
          >
            {choices.length
              ? 'Choose a library'
              : first.hasMembership
                ? 'Waiting for publication'
                : 'No library access'}
          </Title>
          <Text c="dimmed">
            {remembered
              ? 'Your previous library is no longer available.'
              : choices.length
                ? 'Choose where to start browsing.'
                : 'Your administrator can help you get access to a published library.'}
          </Text>
          {choices.map((choice) => (
            <Button
              key={choice.id}
              onClick={() => void select(choice.id)}
            >
              Open {choice.name}
            </Button>
          ))}
          {directory.hasNextPage && (
            <Button
              variant="subtle"
              onClick={() => void fetchNextPage()}
            >
              More libraries
            </Button>
          )}
          <Button
            variant="light"
            loading={isFetching}
            onClick={refresh}
          >
            Refresh
          </Button>
          <Button
            component={Link}
            to="/account"
            variant="subtle"
          >
            Password &amp; sessions
          </Button>
          <Button
            component={Link}
            to="/connections"
            variant="subtle"
          >
            Connections
          </Button>
          {signOut}
        </Stack>
      </Center>
    );
  }
  const scope = `${key}.${current.id}`;
  return (
    <LibraryContext.Provider
      value={{
        current,
        choices,
        select,
        refresh,
        more: directory.hasNextPage ? () => void fetchNextPage() : undefined,
        loadingMore: directory.isFetchingNextPage,
      }}
    >
      <LibraryContent
        key={scope}
        scope={scope}
        choice={current}
        onUnavailable={playing ? undefined : refresh}
      >
        {children}
      </LibraryContent>
    </LibraryContext.Provider>
  );
}

function LibraryContent({
  scope,
  choice,
  onUnavailable,
  children,
}: {
  scope: string;
  choice: LibraryChoice;
  onUnavailable?: () => void;
  children: ReactNode;
}) {
  // Install the request context before any child can start a query. A new query
  // client per entry keeps late results, retries and pagination out of the next view.
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const leave = enterLibrary(scope, choice.id);
    setReady(true);
    return leave;
  }, [
    scope,
    choice.id,
  ]);
  if (!ready) return null;
  return (
    <QueryProvider>
      <VisuallyHidden role="status">{choice.name}</VisuallyHidden>
      {onUnavailable && <LibraryPublicationObserver onUnavailable={onUnavailable} />}
      {children}
    </QueryProvider>
  );
}
