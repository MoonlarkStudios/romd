import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Menu,
  Modal,
  Stack,
  Tabs,
  Text,
  Title,
} from '@mantine/core';
import { IconArrowLeft, IconDots, IconPlus, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { DraftGuardProvider } from '../../components/Administration/DraftGuard';
import { CurationHelp } from '../../components/Workspace/CurationHelp';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useCollection, useDeleteCollection } from '../../hooks/api/useCollectionManagement';
import { usePermissions } from '../../hooks/usePermissions';
import { LibraryPicks } from '../Libraries/LibraryPicks';
import { SelectionWorkspace } from '../Libraries/SelectionWorkspace';
import { CollectionAudiences, useCollectionPlacements } from './CollectionAudiences';
import { CollectionFormModal } from './CollectionFormModal';
import { CollectionGames } from './CollectionGames';
import { CollectionPreview } from './CollectionPreview';
import classes from './Collections.module.css';
import { ContributorGamePicker } from './ContributorGamePicker';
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
  return <CollectionEditor key={collectionId} />;
}

function CollectionEditor() {
  const { collectionId = '' } = useParams();
  const permissions = usePermissions();
  const collection = useCollection(collectionId);
  const placements = useCollectionPlacements(collectionId, permissions.canManageUsers);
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
      ? (params.get('tab') ?? 'games')
      : 'games';
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  if (collection.isError && !collection.data)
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
  const count = detail.itemCount ?? detail.items.length;
  const names = placements.data?.filter((p) => p.hasShelf || p.direct || p.bundleNames?.length);
  const audienceNames = names?.map((p) => p.name).join(', ');
  const shelfNames = names
    ?.filter((p) => p.hasShelf)
    .map((p) => p.name)
    .join(', ');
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
                  {count.toLocaleString()} {count === 1 ? 'game' : 'games'}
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
                leftSection={<IconPlus size={16} />}
                component={Link}
                state={state}
                to={`?${collectionTab(params, 'picks')}`}
                {...workspaceActionProps}
              >
                Add games
              </Button>
            )}
            {canEdit && !permissions.canManageUsers && (
              <Button
                {...workspaceActionProps}
                leftSection={<IconPlus size={16} />}
                onClick={() => setPicking(true)}
              >
                Add games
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
            {canDelete && !names?.some((p) => p.direct || p.bundleNames?.length) && (
              <Menu position="bottom-end">
                <Menu.Target>
                  <ActionIcon
                    size="lg"
                    variant="subtle"
                    color="gray"
                    disabled={busy}
                    aria-label="More collection actions"
                  >
                    <IconDots size={18} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item
                    leftSection={<IconTrash size={16} />}
                    color="red"
                    onClick={() => {
                      remove.reset();
                      setDeleting(true);
                    }}
                  >
                    Delete collection
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
          </Group>
        </Group>
      </div>
      {canEdit && tab === 'games' && (
        <Text
          size="sm"
          c="dimmed"
        >
          {audienceNames ? (
            <>
              Changes stay in the drafts for{' '}
              <Text
                component={Link}
                state={state}
                to={`?${collectionTab(params, 'audiences')}`}
                size="sm"
                className={classes.relationshipLink}
              >
                {(names?.length ?? 0) > 3 ? `${names?.length} libraries` : audienceNames}
              </Text>{' '}
              until each library publishes.
            </>
          ) : !permissions.canManageUsers ? (
            'Each library publishes changes separately.'
          ) : placements.isError ? (
            <Button
              variant="subtle"
              onClick={() => placements.refetch()}
            >
              Retry library associations
            </Button>
          ) : null}
        </Text>
      )}
      {collection.isRefetchError && (
        <Alert color="red">
          Could not refresh these games. You’re seeing the last loaded page.{' '}
          <Button
            variant="subtle"
            onClick={() => collection.refetch()}
          >
            Retry
          </Button>
        </Alert>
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
            value="games"
            disabled={busy}
          >
            Games
          </Tabs.Tab>
          {permissions.canManageUsers && (
            <>
              {!detail.isSystem && (
                <Tabs.Tab
                  value="selection"
                  disabled={busy}
                >
                  Rules
                </Tabs.Tab>
              )}
              <Tabs.Tab
                value="audiences"
                disabled={busy}
              >
                Used in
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
      {tab === 'games' && (
        <CollectionGames
          collection={detail}
          canEdit={canEdit}
          canReview={permissions.canManageUsers && !detail.isSystem}
          shelves={shelfNames}
        />
      )}
      {tab === 'audiences' && <CollectionAudiences collectionId={collectionId} />}
      {tab === 'preview' && (
        <CollectionPreview
          key={collectionId}
          collection={detail}
        />
      )}
      {canEdit && !permissions.canManageUsers && picking && (
        <Modal
          centered
          opened
          onClose={() => {
            if (!busy) setPicking(false);
          }}
          title={`Add games to ${detail.name}`}
          size="lg"
        >
          <ContributorGamePicker
            collection={detail}
            onBusyChange={setBusy}
          />
        </Modal>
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
            This removes the collection from library drafts. Published shelves stay visible until
            each library publishes. Games and files are retained.
          </Text>
          {audienceNames && (
            <Text
              size="sm"
              c="dimmed"
            >
              Affected drafts include {audienceNames}.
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
