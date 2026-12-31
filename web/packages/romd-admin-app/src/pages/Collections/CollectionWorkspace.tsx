import { Alert, Badge, Button, Group, Modal, Stack, Tabs, Text, Title } from '@mantine/core';
import { IconArrowLeft } from '@tabler/icons-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { DraftGuardProvider } from '../../components/Administration/DraftGuard';
import { CurationHelp } from '../../components/Workspace/CurationHelp';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useCollection, useDeleteCollection } from '../../hooks/api/useCollectionManagement';
import { useLibraries } from '../../hooks/api/useLibraryManagement';
import { usePermissions } from '../../hooks/usePermissions';
import { LibraryPicks } from '../Libraries/LibraryPicks';
import { SelectionWorkspace } from '../Libraries/SelectionWorkspace';
import {
  CollectionAttachmentDialog,
  CollectionAudiences,
  useCollectionPlacements,
} from './CollectionAudiences';
import { CollectionBuild } from './CollectionBuild';
import { CollectionFormModal } from './CollectionFormModal';
import { affectedDrafts, collectionRole } from './CollectionImpact';
import { CollectionPreview } from './CollectionPreview';
import classes from './Collections.module.css';
import { collectionBehaviorLabel } from './collectionBehavior';
import { collectionDirectory, collectionTab, libraryPlacementReturn } from './collectionNavigation';

export function CollectionWorkspace() {
  const { collectionId = '' } = useParams();
  const [params] = useSearchParams();
  const { canManageUsers } = usePermissions();
  if (canManageUsers && params.get('tab') === 'selection')
    return (
      <DraftGuardProvider>
        <SelectionWorkspace
          key={collectionId}
          targetId={collectionId}
          collection
        />
      </DraftGuardProvider>
    );
  if (canManageUsers && params.get('tab') === 'picks')
    return (
      <LibraryPicks
        key={collectionId}
        libraryId={collectionId}
        collection
      />
    );
  return <CollectionEditor />;
}

function CollectionEditor() {
  const { collectionId = '' } = useParams();
  const permissions = usePermissions();
  const collection = useCollection(collectionId);
  const placements = useCollectionPlacements(collectionId, permissions.canManageUsers);
  const libraries = useLibraries(permissions.canManageUsers, true);
  const sources = permissions.canManageUsers
    ? (libraries.data ?? []).filter((l) => collectionRole(l, collectionId))
    : [];
  const affected = permissions.canManageUsers
    ? affectedDrafts(libraries.data ?? [], collectionId)
    : [];
  const indirect = affected.filter((l) => !collectionRole(l, collectionId));
  const remove = useDeleteCollection();
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const { directoryPath } = collectionDirectory(params);
  const origin = permissions.canManageUsers && libraryPlacementReturn(state?.libraryReturnTo);
  const tab =
    permissions.canManageUsers &&
    [
      'audiences',
      'preview',
    ].includes(params.get('tab') ?? '')
      ? (params.get('tab') ?? 'build')
      : 'build';
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const previousResetKey = useRef(collectionId);
  useEffect(() => {
    if (previousResetKey.current === collectionId) return;
    previousResetKey.current = collectionId;
    setEditing(false);
    setDeleting(false);
    setAttaching(false);
    setBusy(false);
    setNotice(undefined);
  }, [
    collectionId,
  ]);
  if (collection.isError)
    return (
      <div className={classes.page}>
        <Alert color="red">
          Could not load this collection. It may have been deleted.{' '}
          <Button
            variant="subtle"
            onClick={() => collection.refetch()}
          >
            Retry
          </Button>
        </Alert>
        <Button
          component={Link}
          to={directoryPath}
          variant="subtle"
          mt="md"
        >
          Back to collections
        </Button>
      </div>
    );
  if (!collection.data)
    return (
      <div className={classes.page}>
        <Text>Loading collection…</Text>
      </div>
    );
  const detail = collection.data;
  const canEdit = permissions.canUploadRoms && !detail.isSystem;
  const canDelete = permissions.canManageTitles && !detail.isSystem;
  const audienceNames = placements.data?.map((p) => p.name).join(', ');
  return (
    <div className={classes.page}>
      <Button
        component={Link}
        to={origin || directoryPath}
        state={
          origin
            ? undefined
            : {
                collectionId,
              }
        }
        variant="subtle"
        color="gray"
        p={0}
        leftSection={<IconArrowLeft size={15} />}
        disabled={busy}
      >
        {origin ? 'Back to library' : 'All collections'}
      </Button>
      <div className={classes.header}>
        <Group
          align="flex-start"
          justify="space-between"
        >
          <Group
            align="flex-start"
            wrap="nowrap"
          >
            {detail.coverUrl && (
              <img
                src={detail.coverUrl}
                alt=""
                className={classes.heroArt}
              />
            )}
            <div
              style={{
                minWidth: 0,
              }}
            >
              <Group gap="xs">
                <Title
                  className={classes.heading}
                  order={1}
                >
                  {detail.name}
                </Title>
                <CurationHelp concept="Collections" />
              </Group>
              {detail.description && (
                <Text
                  className={classes.intro}
                  mt="sm"
                >
                  {detail.description}
                </Text>
              )}
              <Group
                gap="sm"
                mt="md"
              >
                <Text
                  size="sm"
                  c="dimmed"
                >
                  {detail.items.length} {detail.items.length === 1 ? 'title' : 'titles'}
                </Text>
                {detail.isSystem ? (
                  <Badge color="gray">System managed</Badge>
                ) : (
                  <Badge
                    variant="light"
                    color="teal"
                  >
                    {collectionBehaviorLabel(detail.behavior)}
                  </Badge>
                )}
              </Group>
            </div>
          </Group>
          <Group>
            {canEdit && permissions.canManageUsers && !busy && (
              <Button
                component={Link}
                state={state}
                to={`?${collectionTab(params, 'picks')}`}
                {...workspaceActionProps}
              >
                Add games
              </Button>
            )}
            {permissions.canManageUsers && !busy && (
              <Button
                component={Link}
                to="/libraries"
                state={{
                  buildFromCollections: [
                    collectionId,
                  ],
                }}
                {...workspaceActionProps}
              >
                Build library
              </Button>
            )}
            {canEdit && (
              <Button
                variant="light"
                {...workspaceActionProps}
                disabled={busy}
                onClick={() => {
                  setNotice(undefined);
                  setEditing(true);
                }}
              >
                Edit details & artwork
              </Button>
            )}
            {canDelete && !sources.length && (
              <Button
                variant="subtle"
                color="red"
                disabled={busy}
                onClick={() => {
                  remove.reset();
                  setDeleting(true);
                }}
              >
                Delete collection
              </Button>
            )}
          </Group>
        </Group>
      </div>
      {permissions.canManageUsers && (
        <Group
          className={classes.shared}
          gap="sm"
        >
          <Text
            size="sm"
            c="dimmed"
          >
            Shown as a shelf in
          </Text>
          {placements.isError ? (
            <Button
              variant="subtle"
              size="compact-xs"
              onClick={() => placements.refetch()}
            >
              Retry library associations
            </Button>
          ) : placements.isPending ? (
            <Text size="sm">Loading libraries...</Text>
          ) : placements.data?.length ? (
            placements.data.map((p) => (
              <Text
                component={Link}
                key={p.libraryId}
                to={`/libraries/${p.libraryId}?tab=collections`}
                size="sm"
                className={classes.relationshipLink}
              >
                {p.name}
              </Text>
            ))
          ) : (
            <Text
              component={Link}
              to={`?${collectionTab(params, 'audiences')}`}
              state={state}
              size="sm"
              className={classes.relationshipLink}
            >
              {sources.length || !libraries.isSuccess
                ? 'Add to a library as a shelf'
                : 'Not used in a library'}
            </Text>
          )}
        </Group>
      )}
      {permissions.canManageUsers && (
        <Stack
          gap={4}
          mt="xs"
        >
          {libraries.isError && (
            <Button
              variant="subtle"
              size="compact-sm"
              onClick={() => libraries.refetch()}
            >
              Retry game sources
            </Button>
          )}
          {sources.length > 0 && (
            <>
              <Group gap="sm">
                <Text
                  size="sm"
                  c="dimmed"
                >
                  {sources.every((l) => collectionRole(l, collectionId) === 'Includes')
                    ? 'Supplies games to'
                    : 'Used in game selection by'}
                </Text>
                {sources.map((library) => (
                  <Text
                    component={Link}
                    key={library.id}
                    to={`/libraries/${library.id}?tab=sources`}
                    size="sm"
                    className={classes.relationshipLink}
                  >
                    {library.name}
                    {collectionRole(library, collectionId) !== 'Includes'
                      ? ` · ${collectionRole(library, collectionId)}`
                      : ''}
                  </Text>
                ))}
              </Group>
              {indirect.length > 0 && (
                <Group gap="xs">
                  <Text size="sm">Also affected through Live rules</Text>
                  {indirect.map((l) => (
                    <Text
                      component={Link}
                      key={l.id}
                      to={`/libraries/${l.id}?tab=sources`}
                      size="sm"
                      className={classes.relationshipLink}
                    >
                      {l.name}
                    </Text>
                  ))}
                </Group>
              )}
              <Text
                size="sm"
                c="dimmed"
              >
                Adding or removing games changes these drafts. Review and publish each library to
                update access.
                {canDelete && ' Remove this source from each library before deleting it.'}
              </Text>
            </>
          )}
        </Stack>
      )}
      {!permissions.canManageUsers && canEdit && (
        <Text
          size="sm"
          c="dimmed"
        >
          Other libraries may use this collection. Edits update shared shelves immediately and can
          change the next publication.
        </Text>
      )}
      {notice && (
        <Text
          role="status"
          size="sm"
        >
          {notice}
        </Text>
      )}
      <Tabs
        value={tab}
        onChange={(value) => {
          if (value && !busy) {
            setNotice(undefined);
            setParams(collectionTab(params, value), {
              state,
            });
          }
        }}
        color="teal"
        mt="lg"
        className={classes.tabs}
        classNames={{
          list: classes.tabsList,
          tab: classes.tab,
        }}
      >
        <Tabs.List>
          <Tabs.Tab
            value="build"
            disabled={busy}
          >
            Build
          </Tabs.Tab>
          {permissions.canManageUsers && (
            <>
              {!detail.isSystem && (
                <Tabs.Tab
                  value="selection"
                  disabled={busy}
                >
                  Selection
                </Tabs.Tab>
              )}
              <Tabs.Tab
                value="audiences"
                disabled={busy}
              >
                Audiences
              </Tabs.Tab>
              <Tabs.Tab
                value="preview"
                disabled={busy}
              >
                Preview
              </Tabs.Tab>
            </>
          )}
        </Tabs.List>
      </Tabs>
      {tab === 'build' && (
        <CollectionBuild
          key={collectionId}
          collection={detail}
          affected={affected}
          audienceNames={audienceNames}
          impactUnavailable={permissions.canManageUsers && !libraries.isSuccess}
          canEdit={canEdit}
          onBusyChange={setBusy}
          onAttach={
            permissions.canManageUsers
              ? () => {
                  setNotice(undefined);
                  setAttaching(true);
                }
              : undefined
          }
        />
      )}
      {tab === 'audiences' && (
        <div className={classes.panel}>
          <CollectionAudiences
            smart={detail.behavior === 'Smart'}
            collectionId={collectionId}
          />
        </div>
      )}
      {tab === 'preview' && (
        <CollectionPreview
          key={collectionId}
          collection={detail}
        />
      )}
      {permissions.canManageUsers && (
        <CollectionAttachmentDialog
          smart={detail.behavior === 'Smart'}
          key={`attach-${collectionId}`}
          collectionId={collectionId}
          opened={attaching}
          onAttached={setNotice}
          onClose={() => setAttaching(false)}
        />
      )}
      <CollectionFormModal
        opened={editing}
        onSaved={() => setNotice('Collection details saved.')}
        onClose={() => setEditing(false)}
        collection={detail}
        coverChoices={detail.items}
        affectedAudiences={audienceNames}
      />
      <Modal
        opened={deleting}
        onClose={() => {
          if (!remove.isPending) setDeleting(false);
        }}
        title={`Delete ${detail.name}?`}
        centered
      >
        <Stack>
          <Text>
            This removes the collection from every attached library. Games and their files are
            retained.
          </Text>
          {audienceNames && (
            <Text
              size="sm"
              c="dimmed"
            >
              Affected audiences: {audienceNames}
            </Text>
          )}
          {remove.isError && <Alert color="red">{remove.error.message}</Alert>}
          <Group justify="flex-end">
            <Button
              variant="subtle"
              disabled={remove.isPending}
              onClick={() => setDeleting(false)}
            >
              Cancel
            </Button>
            <Button
              color="red"
              loading={remove.isPending}
              onClick={async () => {
                try {
                  await remove.mutateAsync(collectionId);
                  navigate(directoryPath);
                } catch {
                  /* Display mutation error. */
                }
              }}
            >
              Delete permanently
            </Button>
          </Group>
        </Stack>
      </Modal>
    </div>
  );
}
