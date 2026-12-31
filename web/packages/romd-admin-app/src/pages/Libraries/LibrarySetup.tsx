import { Alert, Badge, Button, Group, Loader, Stack, Tabs, Title } from '@mantine/core';
import { IconArrowLeft, IconRefresh } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import {
  useDiscardEpoch,
  useDraftGuard,
  useDraftNavigationPending,
} from '../../components/Administration/DraftGuard';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useLibrarySetup } from '../../hooks/api/useLibraryManagement';
import classes from './Libraries.module.css';
import { LibraryGames } from './LibraryGames';
import { libraryDirectory, libraryTabs, previewPath } from './libraryNavigation';

export function LibrarySetup({ libraryId }: { libraryId: string }) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const guard = useDraftGuard();
  const epoch = useDiscardEpoch();
  const navigationPending = useDraftNavigationPending();
  const query = useLibrarySetup(libraryId);
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(false);
  const [reset, setReset] = useState(0);
  const active = params.get('tab') === 'limits' ? 'limits' : 'sources';
  const directory = libraryDirectory(params);
  const path = (tab: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', tab);
    next.delete('choose');
    return next;
  };
  useEffect(() => {
    if (dirty || !preview) return;
    setPreview(false);
    if (navigationPending) return;
    void navigate(
      previewPath(params, {
        mode: 'Draft',
      }),
      {
        state,
      },
    );
  }, [
    dirty,
    preview,
    navigationPending,
    navigate,
    params,
    state,
  ]);

  const library = query.data;
  if (!library)
    return (
      <div className={classes.page}>
        {query.isError ? (
          <Alert
            color="red"
            title="Could not load library setup"
          >
            <Button
              variant="subtle"
              onClick={() => void query.refetch()}
            >
              Retry
            </Button>
            <Button
              component={Link}
              variant="subtle"
              to={`?${path('games')}`}
            >
              Advanced setup
            </Button>
          </Alert>
        ) : (
          <Loader aria-label="Loading library setup" />
        )}
      </div>
    );
  const onTab = (tab: string | null) => {
    if (!tab || tab === active) return;
    const go = () =>
      setParams(path(tab), {
        state,
      });
    if (tab === 'limits' || tab === 'sources')
      guard.navigateWithinEditor(() =>
        setParams(path(tab), {
          replace: true,
          state,
        }),
      );
    else go();
  };
  return (
    <Stack
      className={classes.page}
      gap="md"
    >
      <Group
        justify="space-between"
        gap="xs"
      >
        <Button
          variant="subtle"
          color="gray"
          p={0}
          leftSection={<IconArrowLeft size={15} />}
          onClick={() =>
            state?.selectionOrigin ? navigate(-1) : navigate(directory.directoryPath)
          }
        >
          {state?.selectionOrigin ? 'Back to games' : 'All libraries'}
        </Button>
        <Badge
          variant="light"
          color="teal"
        >
          Draft
        </Badge>
      </Group>
      <Group
        justify="space-between"
        gap="xs"
        className={classes.hero}
      >
        <Title
          order={1}
          className={classes.heading}
        >
          {library.name}
        </Title>
        <Group gap="xs">
          <Button
            component={Link}
            to={`?${path('games')}`}
            variant="subtle"
            color="gray"
          >
            Advanced setup
          </Button>
          {!dirty && (
            <Button
              {...workspaceActionProps}
              component={Link}
              variant="light"
              to={`?${path('overview')}&review=publication`}
            >
              Review publication
            </Button>
          )}
        </Group>
      </Group>
      <Tabs
        className={classes.tabs}
        classNames={{
          list: classes.tabsList,
          tab: classes.tab,
        }}
        value={active}
        onChange={onTab}
      >
        <Tabs.List>
          {libraryTabs
            .filter(([key]) => key !== 'browse' || library.lastMaterializedAt)
            .map(([key, name]) => (
              <Tabs.Tab
                key={key}
                value={key}
              >
                {name}
              </Tabs.Tab>
            ))}
        </Tabs.List>
      </Tabs>
      {active === 'sources' &&
        state?.linkedSourceId &&
        library.configuration?.sourceCollectionIds?.includes(state.linkedSourceId) && (
          <Alert
            color="teal"
            title="Collection linked to Draft"
            withCloseButton
            onClose={() =>
              setParams(params, {
                replace: true,
                state: {
                  ...state,
                  linkedSourceId: undefined,
                },
              })
            }
          >
            Shelf display and Live access are unchanged. Choose Browsable shelf or Featured on Home
            to let people browse the collection.
            {library.configuration.sourceCollectionIds.length > 1 && (
              <Button
                variant="subtle"
                size="compact-xs"
                color="teal"
                onClick={() => {
                  const link = document.getElementById(`linked-source-${state.linkedSourceId}`);
                  link?.focus({
                    preventScroll: true,
                  });
                  link?.scrollIntoView({
                    block: 'center',
                  });
                }}
              >
                Show linked collection
              </Button>
            )}
          </Alert>
        )}
      {!library.configuration || !library.revision ? (
        <Alert color="orange">Open Advanced setup to check this library’s configuration.</Alert>
      ) : (
        <>
          {query.isError && (
            <Alert color="orange">
              Could not refresh saved settings.{' '}
              <Button
                variant="subtle"
                leftSection={<IconRefresh size={14} />}
                onClick={() => void query.refetch()}
              >
                Reload
              </Button>
            </Alert>
          )}
          <LibraryGames
            key={`${reset}:${epoch}`}
            library={library}
            section={active}
            onDirtyChange={setDirty}
            onPreview={() => setPreview(true)}
            onReload={async () => {
              const result = await query.refetch();
              if (result.isSuccess) setReset((n) => n + 1);
            }}
          />
        </>
      )}
    </Stack>
  );
}
