import { Alert, Badge, Button, Group, Loader, Stack, Title } from '@mantine/core';
import { IconArrowLeft, IconRefresh } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useDiscardEpoch, useDraftGuard } from '../../components/Administration/DraftGuard';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useLibrarySetup } from '../../hooks/api/useLibraryManagement';
import { useLibraryPublicationStatus } from '../../hooks/api/useLibraryPublication';
import editor from './BundlePicker.module.css';
import classes from './Libraries.module.css';
import { LibraryPublishDialog } from './LibraryPublishDialog';
import { LibraryRules } from './LibraryRules';
import { LibrarySections } from './LibrarySections';
import { libraryDirectory, previewPath } from './libraryNavigation';
import { needsLibraryRefresh } from './libraryRefresh';

export function LibrarySetup({ libraryId }: { libraryId: string }) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const guard = useDraftGuard();
  const epoch = useDiscardEpoch();
  const query = useLibrarySetup(libraryId);
  const [dirty, setDirty] = useState(false);
  const [review, setReview] = useState(false);
  const publication = useLibraryPublicationStatus(libraryId);
  const publishing = publication.data?.latestAttempt?.isTerminal === false;
  const [reset, setReset] = useState(0);
  const active = params.get('tab') === 'limits' ? 'limits' : 'sources';
  const directory = libraryDirectory(params);
  const path = (tab: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', tab);
    next.delete('choose');
    next.delete('addCollection');
    return next;
  };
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
              to={`?${path('overview')}`}
            >
              Library settings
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
        state: {
          ...state,
          selectionOrigin: undefined,
        },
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
      className={`${classes.page} ${editor.editor}`}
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
          {library.publishedGameCount != null
            ? `${library.publishedGameCount.toLocaleString()} ${library.publishedGameCount === 1 ? 'game' : 'games'} live`
            : library.lastMaterializedAt
              ? 'Live'
              : 'Unpublished draft'}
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
            {...workspaceActionProps}
            variant="light"
            onClick={() =>
              void navigate(
                previewPath(path('preview'), {
                  mode: 'Draft',
                }),
                {
                  state,
                },
              )
            }
          >
            Preview draft
          </Button>
          <Button
            disabled={dirty || library.configurationState !== 'Valid' || publishing}
            {...workspaceActionProps}
            onClick={() => setReview(true)}
          >
            {publishing ? 'Publishing…' : 'Review & publish'}
          </Button>
        </Group>
      </Group>
      {review && (
        <LibraryPublishDialog
          libraryId={libraryId}
          libraryName={library.name}
          action={
            !library.lastMaterializedAt
              ? 'Publish library'
              : needsLibraryRefresh(library)
                ? 'Publish changes'
                : 'Republish library'
          }
          blockedReason={publishing ? 'A publication is already running.' : undefined}
          close={() => setReview(false)}
          accepted={(jobId) => {
            setReview(false);
            setParams(path('overview'), {
              state: {
                ...state,
                publishedLibraryJobId: jobId,
              },
            });
          }}
        />
      )}
      <LibrarySections
        active={active}
        onChange={onTab}
      />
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
            Choose Browsable shelf or Featured on Home to let people browse it after publication.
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
      {library.configuration && library.configuration.titleSelectionMode !== 'Builder' ? (
        <Alert
          color="orange"
          title="This library needs a new draft"
        >
          Build a new library with collections to edit game access.
          <Button
            component={Link}
            variant="subtle"
            to="/libraries?new=1"
          >
            New library
          </Button>
        </Alert>
      ) : !library.configuration || !library.revision ? (
        <Alert color="orange">
          Check this library’s configuration.
          <Button
            component={Link}
            to={`?${path('overview')}`}
            variant="subtle"
          >
            Library settings
          </Button>
        </Alert>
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
          <LibraryRules
            key={`${reset}:${epoch}`}
            library={library}
            section={active}
            onDirtyChange={setDirty}
            onTab={onTab}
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
