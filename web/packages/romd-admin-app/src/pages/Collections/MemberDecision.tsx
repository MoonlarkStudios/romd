import { Alert, Button, Group, Modal, Stack, Text } from '@mantine/core';
import {
  type CollectionItem,
  type GameSelection,
  listCollectionPicks,
} from '@romd/admin-api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import {
  ApiClientError,
  collectionKeys,
  useRemoveCollectionItem,
} from '../../hooks/api/useCollectionManagement';
import { invalidateLibraries } from '../../hooks/api/useLibraryManagement';
import { applySelection, previewSelection } from '../Libraries/useLibraryPicks';

export type Decision = {
  item: CollectionItem;
  action: 'Pin' | 'Skip' | 'Remove';
};

export function MemberDecision({
  collectionId,
  decision,
  dynamic,
  canReview,
  close,
}: {
  collectionId: string;
  decision: Decision;
  dynamic: boolean;
  canReview: boolean;
  close: () => void;
}) {
  const { item, action } = decision;
  const titleId = item.titleId;
  const cache = useQueryClient();
  const review = useQuery({
    queryKey: [
      'member-review',
      collectionId,
      titleId,
      action,
    ],
    gcTime: 0,
    enabled: canReview,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async ({ signal }) => {
      const response = await listCollectionPicks({
        signal,
        path: {
          collectionId,
        },
        query: {
          scope: 'Inspect',
          titleId,
          limit: 1,
        },
      });
      const member = response.data?.titles.items[0];
      if (
        !response.data ||
        !member?.isPicked ||
        member.id !== titleId ||
        !!member.isAutomatic !== !!item.isAutomatic
      )
        throw new Error(
          response.error?.detail ?? 'The game may have changed. Refresh the list and try again.',
        );
      const selection: GameSelection = {
        target: 'Collection',
        targetId: collectionId,
        revision: response.data.revision,
        filters: [],
        add: [],
        remove: [],
        except: [],
        rules: {
          skip:
            action === 'Skip'
              ? [
                  titleId,
                ]
              : [],
          pin:
            action === 'Pin'
              ? [
                  titleId,
                ]
              : [],
          release:
            action === 'Remove'
              ? [
                  titleId,
                ]
              : [],
          restore: [],
        },
      };
      const result = await previewSelection(
        {
          selection,
          review: true,
        },
        signal,
      );
      if (!result.reviewKey) throw new Error('Could not confirm the impact of this change.');
      return {
        selection,
        key: result.reviewKey,
        hasNote: member.selection?.hasNote,
        result,
      };
    },
  });
  const submit = useMutation({
    retry: false,
    mutationFn: async () => {
      if (!review.data) throw new Error('Review this change first.');
      await applySelection(review.data.selection, review.data.key);
    },
    onSuccess: () => {
      void cache.invalidateQueries({
        queryKey: collectionKeys.all,
      });
      void invalidateLibraries(cache);
      close();
    },
  });
  const remove = useRemoveCollectionItem();
  const saving = submit.isPending || remove.isPending;
  const stale =
    remove.error instanceof ApiClientError &&
    (remove.error.status === 409 || remove.error.status === 404);
  const error = review.error ?? submit.error ?? remove.error;
  const result = review.data?.result;
  const unpin = action === 'Remove' && result?.removeCount === 0;
  const directRelease = dynamic && !canReview && action === 'Remove';
  const label = directRelease ? 'Release handpick' : unpin ? 'Unpin' : action;
  return (
    <Modal
      opened
      centered
      title={directRelease ? `Release ${item.titleName}?` : `${label} ${item.titleName}?`}
      onClose={() => {
        if (!saving) close();
      }}
    >
      <Stack gap="sm">
        <Text size="sm">
          {directRelease
            ? 'This game leaves the collection unless it matches a rule. If it matches, it stays in place as an automatic game. Choose Skip afterward to keep it out.'
            : action === 'Pin'
              ? 'Keep this game in the collection even if it stops matching the rules.'
              : action === 'Skip'
                ? 'Keep this game out of all current and future rules. Restore it under Rules.'
                : unpin
                  ? 'This game still matches a rule and will stay in the collection automatically.'
                  : 'Remove this game from the collection. Its files stay in the catalog.'}
        </Text>
        {(review.data?.hasNote ?? !!item.note) && action !== 'Pin' && !unpin && (
          <Text
            c="orange"
            size="sm"
          >
            {directRelease
              ? 'The note stays only if the game remains in the collection.'
              : 'Removing the game also removes its private note.'}
          </Text>
        )}
        {canReview && review.isFetching && <Text role="status">Checking library drafts…</Text>}
        {result?.audiences.map((a) => (
          <Group
            key={a.id}
            justify="space-between"
            gap="xs"
          >
            <Text
              fw={600}
              size="sm"
            >
              {a.name}
            </Text>
            <Text size="sm">
              {a.draftLosses ? 'Loses access' : a.draftGains ? 'Gains access' : 'No access change'}
              {a.isShelf && a.shelfRemovals ? ' · Leaves shelf' : ''}
            </Text>
          </Group>
        ))}
        {(!canReview || !!result?.audiences.length) && (
          <Text
            size="sm"
            c="dimmed"
          >
            Library changes stay in each draft until publication.
          </Text>
        )}
        {error && (
          <Alert color="red">
            {error.message}
            {stale && (
              <Button
                variant="subtle"
                onClick={() => {
                  void cache.invalidateQueries({
                    queryKey: collectionKeys.all,
                  });
                  close();
                }}
              >
                Refresh collection
              </Button>
            )}
            {canReview && (
              <Button
                variant="subtle"
                onClick={() => {
                  submit.reset();
                  void review.refetch();
                }}
              >
                Review again
              </Button>
            )}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button
            variant="subtle"
            disabled={saving}
            onClick={close}
          >
            Cancel
          </Button>
          <Button
            {...workspaceActionProps}
            loading={saving}
            disabled={stale || (canReview && (!review.data || review.isFetching || !!error))}
            onClick={() =>
              canReview
                ? submit.mutate()
                : remove.mutate(
                    {
                      collectionId,
                      titleId,
                      expectedAutomatic: action === 'Skip',
                    },
                    {
                      onSuccess: close,
                    },
                  )
            }
          >
            {directRelease ? label : `${label} game`}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
