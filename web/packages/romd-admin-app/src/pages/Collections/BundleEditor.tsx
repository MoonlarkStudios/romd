import { Alert, Button, Group, Modal, Skeleton, Stack, Text, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type { BundleDetail, CollectionSummary } from '@romd/admin-api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useDraft, useDraftGuard } from '../../components/Administration/DraftGuard';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { useCollections } from '../../hooks/api/useCollectionManagement';
import { ApiClientError, invalidateLibraries } from '../../hooks/api/useLibraryManagement';
import { BundleMembers } from './BundleMembers';
import { BundleReview } from './BundleReview';
import classes from './Bundles.module.css';
import { removeBundle, reviewBundle, saveBundle, useBundle } from './useBundles';

function unknownCreateOutcome(error: Error) {
  const status = error instanceof ApiClientError ? error.status : undefined;
  return !status || status < 400 || status === 408 || status >= 500;
}

interface EditorProps {
  bundleId?: string;
  initialIds?: string[];
  onClose: () => void;
  onSaved: () => void;
}

export function BundleEditor(props: EditorProps) {
  const detail = useBundle(props.bundleId);
  const collections = useCollections();
  const [revision, setRevision] = useState(0);
  if (!collections.data || (props.bundleId && !detail.data)) {
    const error = collections.error ?? detail.error;
    return (
      <Modal
        opened
        title={props.bundleId ? 'Edit bundle' : 'New bundle'}
        onClose={props.onClose}
      >
        {error ? (
          <Alert color="red">
            {error.message}{' '}
            <Button
              size="compact-sm"
              variant="subtle"
              onClick={() => {
                if (collections.isError) void collections.refetch();
                if (props.bundleId && detail.isError) void detail.refetch();
              }}
            >
              Retry
            </Button>
          </Alert>
        ) : (
          <Skeleton height={160} />
        )}
      </Modal>
    );
  }
  return (
    <BundleForm
      {...props}
      key={revision}
      bundle={detail.data}
      collections={collections.data}
      reload={async () => {
        const result = await detail.refetch();
        if (result.error) throw result.error;
        setRevision((current) => current + 1);
      }}
    />
  );
}

function BundleForm({
  bundle,
  collections,
  initialIds = [],
  onClose,
  onSaved,
  reload,
}: EditorProps & {
  bundle?: BundleDetail;
  collections: CollectionSummary[];
  reload: () => Promise<void>;
}) {
  const [original] = useState(bundle);
  const [name, setName] = useState(original?.name ?? '');
  const [ids, setIds] = useState(() => original?.collections.map((c) => c.id) ?? initialIds);
  const [deleting, setDeleting] = useState(false);
  const [reloadError, setReloadError] = useState(false);
  const compact = useMediaQuery('(max-width: 36em)');
  const cache = useQueryClient();
  const guard = useDraftGuard();
  const navigate = useNavigate();
  const review = useMutation({
    mutationFn: reviewBundle,
    retry: false,
    networkMode: 'always',
  });
  const preview = review.data;
  const cleanName = name.trim();
  const originalIds = new Set(original?.collections.map((item) => item.id));
  const dirty =
    cleanName !== (original?.name ?? '') ||
    ids.length !== originalIds.size ||
    ids.some((id) => !originalIds.has(id));
  const linked = bundle?.libraries ?? [];
  const write = useMutation({
    retry: false,
    networkMode: 'always',
    mutationFn: async () => {
      if (deleting && original && !linked.length) return removeBundle(original);
      if (!preview) throw new Error('Review your changes before saving.');
      await saveBundle(
        {
          name: cleanName,
          collectionIds: ids,
          reviewKey: preview.reviewKey,
        },
        original,
      );
    },
    onError: (error) => {
      if (!original && unknownCreateOutcome(error)) void invalidateLibraries(cache);
    },
    onSuccess: () => {
      guard.navigateWithinEditor(onSaved);
      void invalidateLibraries(cache);
      notifications.show({
        message: deleting ? 'Bundle deleted' : original ? 'Bundle saved' : 'Bundle created',
      });
    },
  });
  const locked = write.isPending || review.isPending;
  const unconfirmed = !original && write.isError && unknownCreateOutcome(write.error);
  useDraft(dirty && !unconfirmed, 'Bundle changes', write.isPending);
  if (unconfirmed) {
    function checkDirectory() {
      onClose();
      void navigate('/collections?view=bundles', {
        replace: true,
      });
    }
    return (
      <Modal
        opened
        centered
        title="Check your bundles"
        onClose={checkDirectory}
      >
        <Stack>
          <Alert
            color="orange"
            title="Creation unconfirmed"
            className={classes.copy}
          >
            ROMD may have created <strong>{cleanName}</strong>. Check the bundle directory before
            trying again to avoid creating a duplicate.
          </Alert>
          <Button
            {...workspaceActionProps}
            onClick={checkDirectory}
          >
            Return to bundles
          </Button>
        </Stack>
      </Modal>
    );
  }
  const stale =
    original?.revision !== bundle?.revision ||
    (write.error instanceof ApiClientError && write.error.status === 412);
  const error = write.error ?? review.error;
  const validIds = new Set(collections.map((item) => item.id));
  const missing = ids.filter((id) => !validIds.has(id));
  function check() {
    write.reset();
    review.mutate({
      bundleId: original?.id,
      name: cleanName,
      collectionIds: ids,
    });
  }
  function close() {
    if (!locked) void guard.discardThen(onClose);
  }
  function edit() {
    setDeleting(false);
    review.reset();
    write.reset();
  }
  const heading = deleting
    ? 'Delete bundle?'
    : preview
      ? 'Review bundle'
      : !original
        ? 'New bundle'
        : linked.length > 1
          ? `Edit bundle for ${linked.length} libraries`
          : 'Edit bundle';
  return (
    <Modal
      opened
      centered
      fullScreen={compact}
      size="lg"
      title={heading}
      onClose={close}
      closeButtonProps={{
        disabled: locked,
      }}
      closeOnClickOutside={!dirty && !locked}
    >
      <Stack gap="md">
        {deleting ? (
          <Text className={classes.copy}>
            Delete <strong>{original?.name}</strong>? Its collections and games will stay in ROMD.
          </Text>
        ) : preview ? (
          <BundleReview
            name={cleanName}
            count={ids.length}
            preview={preview}
          />
        ) : (
          <>
            <TextInput
              label="Bundle name"
              data-autofocus
              value={name}
              maxLength={200}
              required
              disabled={locked}
              onChange={(event) => setName(event.currentTarget.value)}
              placeholder="Essentials"
            />
            {linked.length > 0 ? (
              <Text
                size="sm"
                className={classes.copy}
              >
                Used by <strong>{linked.map((library) => library.name).join(', ')}</strong>. Changes
                affect these drafts.
              </Text>
            ) : (
              <Text
                size="sm"
                c="dimmed"
              >
                Choose collections to share across libraries. Overlapping games count once.
              </Text>
            )}
            {missing.length > 0 && (
              <Alert color="orange">
                {missing.length} unavailable.{' '}
                <Button
                  size="compact-xs"
                  variant="subtle"
                  disabled={locked}
                  onClick={() => setIds(ids.filter((id) => validIds.has(id)))}
                >
                  Remove unavailable collections
                </Button>
              </Alert>
            )}
            <div inert={locked || stale}>
              <BundleMembers
                collections={collections}
                ids={ids}
                onChange={setIds}
              />
            </div>
          </>
        )}
        {stale ? (
          <Alert color="orange">
            This bundle changed. Reloading discards your edits.{' '}
            <Button
              variant="subtle"
              size="compact-sm"
              disabled={locked}
              onClick={() => void reload().catch(() => setReloadError(true))}
            >
              Reload bundle
            </Button>
            {reloadError && ' Could not reload. Try again.'}
          </Alert>
        ) : (
          error && <Alert color="red">{error.message}</Alert>
        )}
        <Group
          justify="space-between"
          gap="xs"
          className={classes.actions}
        >
          {original && !linked.length && !preview && !deleting && !dirty && (
            <Button
              color="red"
              variant="subtle"
              disabled={locked || stale}
              onClick={() => setDeleting(true)}
            >
              Delete bundle
            </Button>
          )}
          <Group
            gap="xs"
            ml="auto"
          >
            <Button
              variant="default"
              disabled={locked}
              onClick={preview || deleting ? edit : close}
            >
              {preview ? 'Back to selection' : 'Cancel'}
            </Button>
            {deleting ? (
              <Button
                color="red"
                disabled={stale || !!linked.length}
                loading={write.isPending}
                onClick={() => write.mutate()}
              >
                Delete bundle
              </Button>
            ) : preview && !write.error ? (
              <Button
                {...workspaceActionProps}
                disabled={stale}
                loading={write.isPending}
                onClick={() => write.mutate()}
              >
                {original ? 'Save bundle' : 'Create bundle'}
              </Button>
            ) : (
              <Button
                {...workspaceActionProps}
                disabled={stale || !cleanName || !ids.length || !dirty || !!missing.length}
                loading={review.isPending}
                onClick={check}
              >
                {error ? 'Review again' : 'Review bundle'}
              </Button>
            )}
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}
