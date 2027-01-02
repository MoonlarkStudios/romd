import { Alert, Button, Loader, Stack } from '@mantine/core';
import { IconArrowLeft, IconRefresh } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useDiscardEpoch, useDraftGuard } from '../../components/Administration/DraftGuard';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useLibrarySetup } from '../../hooks/api/useLibraryManagement';
import { useLibraryPublicationStatus } from '../../hooks/api/useLibraryPublication';
import classes from './Libraries.module.css';
import { LibraryHeader } from './LibraryHeader';
import { LibraryPublishDialog } from './LibraryPublishDialog';
import { LibraryRules } from './LibraryRules';
import { LibrarySections } from './LibrarySections';
import { libraryDirectory, previewPath } from './libraryNavigation';
import { needsLibraryRefresh, publicationStatus } from './libraryRefresh';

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
    next.delete('placements');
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
  const inherited = !!(
    library.configuration?.sourceLibraryId ||
    library.configuration?.libraryInputs?.length ||
    library.configuration?.inheritCollections
  );
  const onTab = (tab: string | null) => {
    if (!tab || tab === active) return;
    if (tab === 'preview') {
      void navigate(
        previewPath(path('preview'), {
          mode: 'Draft',
        }),
        {
          state: {
            ...state,
            selectionOrigin: undefined,
          },
        },
      );
      return;
    }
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
    <div className={classes.page}>
      <LibraryHeader
        name={library.name}
        status={publicationStatus(library)}
        back={
          <Button
            variant="subtle"
            color="gray"
            px={0}
            leftSection={<IconArrowLeft size={15} />}
            onClick={() =>
              state?.selectionOrigin ? navigate(-1) : navigate(directory.directoryPath)
            }
          >
            {state?.selectionOrigin ? 'Back to games' : 'All libraries'}
          </Button>
        }
        actions={
          <Button
            disabled={dirty || library.configurationState !== 'Valid' || publishing}
            {...workspaceActionProps}
            onClick={() => setReview(true)}
          >
            {publishing ? 'Publishing…' : 'Review & publish'}
          </Button>
        }
      >
        <LibrarySections
          active={active}
          onChange={onTab}
        />
      </LibraryHeader>
      <Stack gap="md">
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
              Choose + Shelf to let people browse it after publication. Star the shelf to feature it
              on Home.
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
        {library.configuration &&
        (inherited || library.configuration.titleSelectionMode !== 'Builder') ? (
          <Alert
            color="orange"
            title="Rebuild this library"
          >
            {inherited
              ? 'This library inherits games or shelves. Create a new library with collections and bundles, then review its shelves and audience limits before moving people.'
              : 'Create a new library with collections to edit game access.'}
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
    </div>
  );
}
