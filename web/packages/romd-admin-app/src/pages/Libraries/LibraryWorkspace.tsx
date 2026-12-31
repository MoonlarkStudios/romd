import {
  Alert,
  Badge,
  Button,
  Group,
  Menu,
  Modal,
  NativeSelect,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import type { ExportLibraryRequest } from '@romd/admin-api-client';
import {
  IconArrowLeft,
  IconDots,
  IconDownload,
  IconEye,
  IconRefresh,
  IconSettings,
  IconTrash,
} from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useSearchParams,
} from 'react-router';
import {
  DraftGuardProvider,
  useDiscardEpoch,
  useDraftNavigationPending,
} from '../../components/Administration/DraftGuard';
import { AudiencePreview } from '../../components/AudiencePreview/AudiencePreview';
import { collectionPreviewReturnPath } from '../../components/Title/reviewHandoff';
import { CurationHelp } from '../../components/Workspace/CurationHelp';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useAuth } from '../../contexts/AuthContext';
import { useExportLibrary } from '../../hooks/api/useExport';
import { useJob, useJobs } from '../../hooks/api/useJobs';
import { useLibraryAttachments } from '../../hooks/api/useLibraryExperience';
import {
  invalidateLibraryPreviews,
  libraryManagementKeys,
  useDeleteLibrary,
  useLibrary,
} from '../../hooks/api/useLibraryManagement';
import {
  libraryPublicationReviewKey,
  useLibraryPublicationStatus,
} from '../../hooks/api/useLibraryPublication';
import { archiveFormatLabel } from '../../utils/archiveFormats';
import { DraftHealth } from './DraftHealth';
import { previewGameFacts } from './GameVisibility';
import classes from './Libraries.module.css';
import { LibraryBrowser } from './LibraryBrowser';
import { LibraryCollections } from './LibraryCollections';
import { LibraryDiagnostics } from './LibraryDiagnostics';
import { LibraryGames } from './LibraryGames';
import { LibraryPeople } from './LibraryPeople';
import { LibraryPicks } from './LibraryPicks';
import { LibraryPublicationProgress, LibraryPublishDialog } from './LibraryPublishDialog';
import { LibraryRules } from './LibraryRules';
import { LibrarySections } from './LibrarySections';
import { LibrarySetup } from './LibrarySetup';
import { LibraryRelationships } from './LibrarySource';
import { libraryDirectory, previewPath } from './libraryNavigation';
import { awaitsFirstPublication, needsLibraryRefresh, publicationStatus } from './libraryRefresh';
import { SelectionWorkspace } from './SelectionWorkspace';

const tabs = [
  'games',
  'collections',
  'access',
  'preview',
  'overview',
] as const;

export function LibraryWorkspace() {
  const { libraryId = '' } = useParams();
  const [params] = useSearchParams();
  const { state } = useLocation();
  const direct = !params.has('inspect') && !params.has('review');
  if (!params.has('tab') && direct && params.get('status') !== 'invalid') {
    const next = new URLSearchParams(params);
    next.set('tab', 'browse');
    return (
      <Navigate
        replace
        to={`?${next}`}
        state={state}
      />
    );
  }
  const browse = direct && params.get('tab') === 'browse';
  return (
    <DraftGuardProvider>
      {direct &&
      (params.get('tab') === 'limits' ||
        (params.get('tab') === 'sources' &&
          !Array.from(params.keys()).some((key) => key.startsWith('choice')))) ? (
        <LibrarySetup
          key={libraryId}
          libraryId={libraryId}
        />
      ) : direct && params.get('tab') === 'sources' ? (
        <SelectionWorkspace
          key={libraryId}
          targetId={libraryId}
        />
      ) : direct && params.get('tab') === 'picks' ? (
        <LibraryPicks
          key={libraryId}
          libraryId={libraryId}
        />
      ) : browse ? (
        <LibraryBrowser
          key={libraryId}
          libraryId={libraryId}
        />
      ) : (
        <LibraryWorkspaceContent
          key={libraryId}
          libraryId={libraryId}
        />
      )}
    </DraftGuardProvider>
  );
}

function LibraryWorkspaceContent({ libraryId }: { libraryId: string }) {
  const query = useLibrary(libraryId);
  const attachments = useLibraryAttachments(libraryId);
  const cache = useQueryClient();
  const publication = useLibraryPublicationStatus(libraryId);
  const [acceptedId, setAcceptedId] = useState<string>();
  const exact = useJob(acceptedId).data;
  const latest = publication.data?.latestAttempt;
  const displayedAttempt =
    acceptedId && latest?.jobId !== acceptedId
      ? {
          jobId: acceptedId,
          phase: exact?.phase ?? 'Pending',
          isTerminal: exact?.isTerminal ?? false,
          outcome: exact?.jobType === 'materialization' ? exact.publicationOutcome : null,
        }
      : latest;
  const settledId = displayedAttempt?.isTerminal ? displayedAttempt.jobId : undefined;
  useEffect(() => {
    if (!acceptedId || !latest) return;
    const historyCaughtUp = latest.jobId === acceptedId && latest.isTerminal;
    const newerAttempt =
      exact?.createdAt && Date.parse(latest.createdAt) > Date.parse(exact.createdAt);
    if (historyCaughtUp || newerAttempt) setAcceptedId(undefined);
  }, [
    acceptedId,
    exact?.createdAt,
    latest,
  ]);
  useEffect(() => {
    if (settledId) {
      void cache.invalidateQueries({
        queryKey: libraryManagementKeys.detail(libraryId),
      });
      void invalidateLibraryPreviews(cache);
      void cache.invalidateQueries({
        queryKey: libraryManagementKeys.lists(),
      });
      void cache.invalidateQueries({
        queryKey: libraryManagementKeys.visibilityForAllTitles(),
        predicate: (query) => query.queryKey.at(-1) === libraryId,
      });
      void cache.invalidateQueries({
        queryKey: libraryManagementKeys.diagnosticsFor(libraryId),
      });
      void cache.invalidateQueries({
        queryKey: libraryPublicationReviewKey(libraryId),
      });
    }
  }, [
    cache,
    libraryId,
    settledId,
  ]);
  const jobs = useJobs();
  const exporter = useExportLibrary();
  const [exportFormat, setExportFormat] =
    useState<NonNullable<ExportLibraryRequest['format']>>('original');
  const [queuedExport, setQueuedExport] = useState<{
    jobId: string;
    label: string;
  } | null>(null);
  const exportJob = (jobs.data ?? []).find((job) => job.id === queuedExport?.jobId);
  const refreshing = displayedAttempt?.isTerminal === false;
  const remove = useDeleteLibrary();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { state, key } = useLocation();
  const navigation = useNavigationType();
  const [inspectionAttempt, setInspectionAttempt] = useState(0);
  const returnFocus = useRef(new Map<string, string>());
  useEffect(() => {
    if (navigation !== 'POP') return;
    const id = returnFocus.current.get(key);
    if (id) document.getElementById(id)?.focus();
  }, [
    key,
    navigation,
  ]);
  const collectionReturn = collectionPreviewReturnPath(state?.collectionReturnTo);
  const reviewing = params.get('review') === 'publication';
  const setReviewing = (open: boolean) => {
    const next = new URLSearchParams(params);
    if (open) next.set('review', 'publication');
    else {
      next.delete('review');
      if (!next.has('tab')) next.set('tab', 'overview');
    }
    setParams(next, {
      state,
      replace: true,
    });
  };
  const active = tabs.find((t) => t === params.get('tab')) ?? 'overview';
  const {
    inspect,
    origin,
    originLabel,
    directoryPath: librariesPath,
    status: directoryStatus,
    search,
  } = libraryDirectory(params);
  const [dirty, setDirty] = useState(false);
  const navigationPending = useDraftNavigationPending();
  const [previewAfterSave, setPreviewAfterSave] = useState(false);
  // Let the editor clear its draft guard before leaving the saved form.
  useEffect(() => {
    if (dirty || !previewAfterSave) return;
    setPreviewAfterSave(false);
    if (active === 'games' && !navigationPending)
      void navigate(
        previewPath(params, {
          mode: 'Draft',
        }),
        {
          state,
        },
      );
  }, [
    active,
    dirty,
    previewAfterSave,
    navigationPending,
    navigate,
    params,
    state,
  ]);
  const [discardSettings, setDiscardSettings] = useState(false);
  const [settings, setSettings] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // The settings modal is not URL-bound, so a discarded Back/Forward within this library must close it and drop its draft.
  const discardEpoch = useDiscardEpoch();
  const [handledDiscard, setHandledDiscard] = useState(discardEpoch);
  if (handledDiscard !== discardEpoch) {
    setHandledDiscard(discardEpoch);
    setSettings(false);
    setDiscardSettings(false);
  }
  const go = (tab: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', tab);
    next.delete('placements');
    if (tab === 'browse' || tab === 'sources' || tab === 'limits') {
      next.delete('inspect');
      next.delete('review');
    }
    setParams(next, {
      state,
    });
  };
  if (query.isPending)
    return (
      <Skeleton
        h={360}
        radius="lg"
      />
    );
  if (query.isError || !query.data)
    return (
      <Alert
        color="red"
        title="Library unavailable"
      >
        <Text>This library could not be loaded.</Text>
        <Button
          component={Link}
          to={librariesPath}
          variant="subtle"
        >
          Back to libraries
        </Button>
      </Alert>
    );
  const library = query.data;
  const status = publicationStatus(library);
  const publishBlockedReason = refreshing
    ? 'A publication is already running.'
    : library.configurationState !== 'Valid'
      ? 'Repair the saved library rules before publishing.'
      : dirty
        ? 'Save your changes before publishing.'
        : undefined;
  const publishLabel = !library.lastMaterializedAt
    ? 'Publish library'
    : needsLibraryRefresh(library)
      ? 'Publish changes'
      : 'Republish library';
  const rows = attachments.data ?? [];
  // The server lists original first. A refreshed library can stop offering the chosen format; the export then
  // falls back to that first choice.
  const exportChoice =
    library.exportFormats.find((choice) => choice.format === exportFormat) ??
    library.exportFormats[0];
  return (
    <div
      className={classes.page}
      onClickCapture={(event) => {
        const trigger =
          event.target instanceof Element ? event.target.closest('a[id], button[id]') : null;
        if (trigger?.id) returnFocus.current.set(key, trigger.id);
      }}
    >
      <Group gap="md">
        <Button
          component={Link}
          to={collectionReturn ?? librariesPath}
          variant="subtle"
          color="gray"
          leftSection={<IconArrowLeft size={15} />}
          px={0}
        >
          {collectionReturn
            ? 'Back to collection preview'
            : inspect
              ? 'Choose another library'
              : directoryStatus || search
                ? 'Back to libraries'
                : 'All libraries'}
        </Button>
        {origin && (
          <Button
            component={Link}
            to={origin}
            variant="subtle"
            size="compact-sm"
          >
            {originLabel}
          </Button>
        )}
      </Group>
      <div className={classes.hero}>
        <Group
          justify="space-between"
          align="flex-start"
        >
          <Stack gap="sm">
            <Group>
              {library.isDefault && (
                <Badge
                  color="gray"
                  size="sm"
                >
                  Default
                </Badge>
              )}
            </Group>
            <Group gap="xs">
              <Title
                order={1}
                className={classes.heading}
              >
                {library.name}
              </Title>
              <CurationHelp concept="Libraries" />
            </Group>
          </Stack>
          <Group>
            {active === 'overview' && (
              <>
                {library.exportFormats.length > 1 && (
                  <NativeSelect
                    aria-label="Library export format"
                    value={exportChoice.format}
                    disabled={exporter.isPending}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      const choice = library.exportFormats.find(
                        (offered) => offered.format === value,
                      );
                      if (choice) setExportFormat(choice.format);
                    }}
                    data={library.exportFormats.map((choice) => ({
                      value: choice.format,
                      label: archiveFormatLabel(choice),
                    }))}
                  />
                )}
                <Button
                  {...workspaceActionProps}
                  variant="light"
                  leftSection={<IconDownload size={17} />}
                  loading={exporter.isPending}
                  disabled={
                    !libraryId ||
                    library.configurationState !== 'Valid' ||
                    awaitsFirstPublication(library)
                  }
                  onClick={() =>
                    exporter.mutate(
                      {
                        libraryId,
                        format: exportChoice.format,
                      },
                      {
                        onSuccess: (result) =>
                          setQueuedExport({
                            jobId: result.jobId,
                            label: archiveFormatLabel(exportChoice),
                          }),
                      },
                    )
                  }
                >
                  Export library ZIP
                </Button>
              </>
            )}
            <Button
              {...workspaceActionProps}
              variant={needsLibraryRefresh(library) ? 'filled' : 'light'}
              leftSection={<IconRefresh size={17} />}
              loading={refreshing}
              disabled={!!publishBlockedReason}
              onClick={() => setReviewing(true)}
            >
              {refreshing ? 'Publishing library…' : 'Review & publish'}
            </Button>
            {active !== 'preview' && (
              <Button
                variant="light"
                {...workspaceActionProps}
                leftSection={<IconEye size={17} />}
                onClick={() => go('preview')}
              >
                Preview
              </Button>
            )}
            {active === 'overview' && (
              <Button
                {...workspaceActionProps}
                variant="light"
                leftSection={<IconSettings size={16} />}
                disabled={dirty}
                onClick={() => setSettings(true)}
              >
                Edit details
              </Button>
            )}
            <Menu position="bottom-end">
              <Menu.Target>
                <Button
                  variant="subtle"
                  color="gray"
                  aria-label="Library actions"
                  px="xs"
                >
                  <IconDots size={20} />
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  disabled={dirty}
                  leftSection={<IconSettings size={16} />}
                  onClick={() => setSettings(true)}
                >
                  Library details
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item
                  color="red"
                  disabled={library.isDefault}
                  leftSection={<IconTrash size={16} />}
                  onClick={() => setDeleting(true)}
                >
                  Delete library
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </div>
      {exporter.isError && (
        <Alert
          color="red"
          mb="lg"
          title="Export unavailable"
        >
          {exporter.error.message}
        </Alert>
      )}
      {queuedExport && (
        <Alert
          mb="lg"
          title={exportJob ? 'Export progress' : 'Export queued'}
        >
          <Stack gap="xs">
            <Text size="sm">{queuedExport.label}</Text>
            {exportJob && (
              <Text size="sm">
                {exportJob.phase} · {exportJob.progressPercent}%
              </Text>
            )}
            <Button
              component={Link}
              to={`/jobs/${queuedExport.jobId}`}
              variant="subtle"
              w="fit-content"
            >
              View export progress
            </Button>
          </Stack>
        </Alert>
      )}
      {library.configurationState !== 'Valid' && (
        <Alert
          color="red"
          title="This audience needs attention"
          mb="lg"
        >
          {library.configurationError ?? 'Review and save the library rules to restore access.'}
        </Alert>
      )}
      {library.configurationState === 'Valid' && !refreshing && status && (
        <Alert
          color="yellow"
          mb="lg"
          title={status}
        >
          {!library.lastMaterializedAt
            ? 'Review the games in this draft, then publish it to make them available to its audience.'
            : 'Your audience keeps the published library until these changes are published.'}
        </Alert>
      )}
      <LibraryPublicationProgress attempt={displayedAttempt} />
      {library.starterSetupComplete &&
        library.lastMaterializedAt &&
        library.configurationState === 'Valid' &&
        active !== 'access' && <StarterLibraryHandoff libraryId={libraryId} />}
      {reviewing && (
        <LibraryPublishDialog
          libraryId={libraryId}
          usesLiveRules={
            library.configuration?.sourceMode === 'LiveRules' ||
            !!library.configuration?.libraryInputs?.some((i) => i.mode === 'LiveRules')
          }
          action={publishLabel}
          blockedReason={publishBlockedReason}
          close={() => setReviewing(false)}
          accepted={(jobId) => {
            setAcceptedId(jobId);
            setReviewing(false);
          }}
        />
      )}
      <LibrarySections
        active={
          active === 'preview' && !library.lastMaterializedAt && params.get('section') === 'games'
            ? 'browse'
            : active
        }
        onChange={go}
      />
      {active === 'overview' && (
        <Stack gap="xl">
          <SimpleGrid
            cols={{
              base: 1,
              sm: 3,
            }}
            spacing="lg"
          >
            <div className={classes.overviewStat}>
              <Text
                size="sm"
                c="dimmed"
              >
                Published library
              </Text>
              <Text
                className={classes.stat}
                mt="sm"
              >
                {library.publishedGameCount != null
                  ? `${library.publishedGameCount.toLocaleString()} owned ${library.publishedGameCount === 1 ? 'game' : 'games'}`
                  : 'Not published'}
              </Text>
              <Text
                c="dimmed"
                size="sm"
                mt="sm"
              >
                {library.lastMaterializedAt
                  ? `${library.itemCount.toLocaleString()} ${library.itemCount === 1 ? 'release' : 'releases'}`
                  : 'Publish the draft to see game and release counts.'}
              </Text>
            </div>
            <div className={classes.overviewStat}>
              <Text
                size="sm"
                c="dimmed"
              >
                Attached collections
              </Text>
              <Text
                className={classes.stat}
                mt="sm"
              >
                {attachments.isSuccess ? rows.length : '—'}
              </Text>
              <Text
                c="dimmed"
                size="sm"
                mt="sm"
              >
                {attachments.isError
                  ? 'Could not load collections'
                  : `${rows.filter((r) => r.isFeatured).length} featured in discovery`}
              </Text>
              <Button
                variant="subtle"
                {...workspaceActionProps}
                size="compact-sm"
                mt="md"
                onClick={() => go('collections')}
              >
                Arrange shelves
              </Button>
            </div>
            <div className={classes.overviewStat}>
              <Text
                size="sm"
                c="dimmed"
              >
                Content ratings
              </Text>
              <Text
                className={classes.stat}
                mt="sm"
              >
                {!library.configuration
                  ? 'Review rules'
                  : library.configuration.contentRatingPolicy?.maxMinimumAge == null
                    ? 'No ceiling'
                    : `Up to ${library.configuration.contentRatingPolicy.maxMinimumAge}`}
              </Text>
              <Text
                c="dimmed"
                size="sm"
                mt="sm"
              >
                {library.configuration?.contentRatingPolicy?.maxMinimumAge == null
                  ? 'No rating-age ceiling. Other audience limits still apply.'
                  : 'Maximum content-rating age'}
              </Text>
              <Button
                variant="subtle"
                {...workspaceActionProps}
                size="compact-sm"
                mt="md"
                onClick={() => go(inspect ? 'games' : 'limits')}
              >
                Edit content ratings
              </Button>
            </div>
          </SimpleGrid>
          <DraftHealth libraryId={libraryId} />
          <LibraryRelationships library={library} />
          <Group justify="space-between">
            <Text
              size="sm"
              c="dimmed"
            >
              {library.lastMaterializedAt
                ? `Published ${new Date(library.lastMaterializedAt).toLocaleString()}`
                : 'This draft has never been published.'}
            </Text>
            {(refreshing || status) && (
              <Badge color={library.configurationState !== 'Valid' ? 'red' : 'yellow'}>
                {refreshing ? 'Publishing' : status}
              </Badge>
            )}
          </Group>
        </Stack>
      )}
      {active === 'games' && (
        <LibraryGames
          key={`${libraryId}:${discardEpoch}`}
          library={library}
          onDirtyChange={setDirty}
          onAddGames={
            library.configurationState === 'Valid' && !inspect
              ? (scope) => {
                  const next = new URLSearchParams(params);
                  if (scope === 'Picked') {
                    next.set('tab', 'sources');
                    next.set('choice', 'Handpicked');
                  } else {
                    next.set('tab', 'picks');
                    next.set('from', 'games');
                  }
                  setParams(next, {
                    state: {
                      ...state,
                      pickLibraryName: library.name,
                    },
                  });
                }
              : undefined
          }
          onPreview={() => setPreviewAfterSave(true)}
        />
      )}
      {active === 'collections' && (
        <LibraryCollections
          libraryName={library.name}
          libraryId={libraryId}
          sourceIds={Array.from(
            new Set([
              ...(library.configuration?.sourceCollectionIds ?? []),
              ...(library.configuration?.bundles?.flatMap((bundle) => bundle.collectionIds) ?? []),
            ]),
          )}
        />
      )}
      {active === 'access' && <LibraryPeople library={library} />}
      {active === 'preview' && (
        <Stack gap="lg">
          <LibraryDiagnostics
            key={`${inspect}:${inspectionAttempt}`}
            libraryId={libraryId}
            published={!!library.lastMaterializedAt}
          />
          <AudiencePreview
            libraryId={libraryId}
            defaultMode={needsLibraryRefresh(library) ? 'Draft' : 'Live'}
            onReview={() => setReviewing(true)}
            onInspect={(title) => {
              const rowId = `inspect-${title.id}`;
              returnFocus.current.set(
                key,
                document.getElementById(rowId) ? rowId : 'inspect-visible-game',
              );
              if (inspect === title.id) {
                setInspectionAttempt((attempt) => attempt + 1);
                return;
              }
              const next = new URLSearchParams(params);
              next.set('inspect', title.id);
              setParams(next, {
                state: {
                  ...state,
                  previewGame: previewGameFacts(title),
                },
              });
            }}
          />
        </Stack>
      )}
      <Modal
        opened={settings}
        onClose={() => {
          if (dirty) setDiscardSettings(true);
          else setSettings(false);
        }}
        title="Library details"
        radius="lg"
        size="lg"
      >
        <LibraryRules
          key={`${libraryId}-${settings}`}
          library={library}
          onDirtyChange={setDirty}
          section="settings"
        />
      </Modal>
      <Modal
        opened={discardSettings}
        onClose={() => setDiscardSettings(false)}
        title="Leave unsaved changes?"
        radius="lg"
        centered
      >
        <Stack>
          <Text>Your edits have not been saved. Stay here to finish, or discard them.</Text>
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => setDiscardSettings(false)}
            >
              Keep editing
            </Button>
            <Button
              color="red"
              onClick={() => {
                setDirty(false);
                setSettings(false);
                setDiscardSettings(false);
              }}
            >
              Discard changes
            </Button>
          </Group>
        </Stack>
      </Modal>
      <Modal
        opened={deleting}
        onClose={() => setDeleting(false)}
        title={`Delete ${library.name}?`}
        radius="lg"
      >
        <Stack>
          <Text>
            People assigned to this library will lose access. Shared collections and stored games
            are retained.
          </Text>
          {remove.isError && <Alert color="red">{remove.error.message}</Alert>}
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => setDeleting(false)}
            >
              Cancel
            </Button>
            <Button
              color="red"
              loading={remove.isPending}
              onClick={async () => {
                try {
                  await remove.mutateAsync(libraryId);
                  navigate('/libraries');
                } catch {
                  /* Visible error. */
                }
              }}
            >
              Delete library
            </Button>
          </Group>
        </Stack>
      </Modal>
    </div>
  );
}

function StarterLibraryHandoff({ libraryId }: { libraryId: string }) {
  const { user } = useAuth();
  if (user?.libraryId !== libraryId) return null;

  return (
    <Alert
      mb="lg"
      title="Your library is ready"
    >
      <Stack gap="xs">
        <Text size="sm">
          Sign in to the consumer portal with this account. When you’re ready to share, assign
          people from this library’s People tab.
        </Text>
        <Group gap="xs">
          {user.consumerPortalUrl && (
            <Button
              component="a"
              href={user.consumerPortalUrl}
              variant="light"
              {...workspaceActionProps}
            >
              Open consumer portal
            </Button>
          )}
          <Button
            component={Link}
            to={`/libraries/${libraryId}?tab=access`}
            variant="subtle"
            {...workspaceActionProps}
          >
            Go to People
          </Button>
        </Group>
      </Stack>
    </Alert>
  );
}
