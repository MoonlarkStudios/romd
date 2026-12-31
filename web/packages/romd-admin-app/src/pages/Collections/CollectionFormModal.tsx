import {
  Accordion,
  Alert,
  Button,
  Group,
  Image,
  Modal,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { CollectionItem, CollectionSummary } from '@romd/admin-api-client';
import { IconAlertCircle } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import {
  ApiClientError,
  useCreateCollection,
  useMemberPage,
  useUpdateCollection,
} from '../../hooks/api/useCollectionManagement';
import { usePlatforms } from '../../hooks/api/usePlatforms';

interface CollectionFormModalProps {
  opened: boolean;
  onClose: () => void;
  /** When set, the modal edits this collection; otherwise it creates a new one. */
  collection: CollectionSummary | null;
  onSaved?: (collectionId: string) => void;
  coverChoices?: CollectionItem[];
  affectedAudiences?: string;
}

export function CollectionFormModal({
  opened,
  onClose,
  collection,
  onSaved,
  coverChoices = [],
  affectedAudiences,
}: CollectionFormModalProps) {
  const isEdit = collection !== null;
  const { data: platforms } = usePlatforms();
  const createCollection = useCreateCollection();
  const updateCollection = useUpdateCollection();

  const [name, setName] = useState('');
  const [coverMediaId, setCoverMediaId] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [systemKey, setPlatformId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [coverSearch, setCoverSearch] = useState('');
  const [coverTerm] = useDebouncedValue(coverSearch.trim(), 250);
  const covers = useMemberPage(
    collection?.id ?? '',
    opened && (collection?.itemCount ?? 0) > coverChoices.length ? coverTerm : '',
  );

  // Reset the form whenever the modal opens for a different target.
  useEffect(() => {
    if (opened) {
      setCoverSearch('');
      setName(collection?.name ?? '');
      setCoverMediaId(collection?.coverUrl?.match(/^\/media\/([^/?#]+)$/)?.[1] ?? null);
      setDescription(collection?.description ?? '');
      setPlatformId(collection?.systemKey ?? null);
      setError(null);
    }
  }, [
    opened,
    collection,
  ]);

  const platformOptions = useMemo(
    () =>
      (platforms ?? []).map((p) => ({
        value: p.key,
        label: p.name,
      })),
    [
      platforms,
    ],
  );

  const coverOptions = [
    ...new Map(
      (covers.data?.items ?? coverChoices).flatMap((item) => {
        const id = item.coverUrl?.match(/^\/media\/([^/?#]+)$/)?.[1];
        return id
          ? [
              [
                id,
                {
                  value: id,
                  label: item.titleName,
                },
              ] as const,
            ]
          : [];
      }),
    ).values(),
  ];
  const existingCover = collection?.coverUrl?.match(/^\/media\/([^/?#]+)$/)?.[1];
  if (existingCover && !coverOptions.some((option) => option.value === existingCover))
    coverOptions.unshift({
      value: existingCover,
      label: 'Current artwork',
    });
  const isPending = createCollection.isPending || updateCollection.isPending;
  const trimmedName = name.trim();

  const handleSubmit = async () => {
    if (!trimmedName) {
      setError('Name is required.');
      return;
    }
    setError(null);

    const request = {
      name: trimmedName,
      description: description.trim() || null,
      systemKey,
      ...(isEdit
        ? {
            coverMediaId,
          }
        : {}),
    };

    try {
      if (isEdit && collection) {
        const updated = await updateCollection.mutateAsync({
          collectionId: collection.id,
          request,
        });
        onSaved?.(updated.id);
      } else {
        const created = await createCollection.mutateAsync(request);
        onSaved?.(created.id);
      }
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Something went wrong. Please try again.',
      );
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (!isPending) onClose();
      }}
      title={isEdit ? 'Collection details & artwork' : 'New collection'}
      centered
    >
      <Stack gap="md">
        {error && (
          <Alert
            icon={<IconAlertCircle size={16} />}
            color="red"
            variant="light"
          >
            {error}
          </Alert>
        )}

        {!isEdit && (
          <Text
            size="sm"
            c="dimmed"
          >
            Curated collection · Handpick games or add rules. You approve every update.
          </Text>
        )}
        {isEdit && (
          <Text
            size="sm"
            c="dimmed"
          >
            {affectedAudiences
              ? `Changes go to drafts in ${affectedAudiences}. Each library publishes separately.`
              : 'Libraries using this collection receive changes in their drafts.'}
          </Text>
        )}
        <TextInput
          label="Name"
          placeholder="e.g. Essential RPGs"
          required
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          data-autofocus
        />

        <Accordion defaultValue={isEdit ? 'details' : null}>
          <Accordion.Item value="details">
            <Accordion.Control>Optional details</Accordion.Control>
            <Accordion.Panel>
              <Stack gap="md">
                <Textarea
                  label="Description"
                  autosize
                  minRows={2}
                  maxRows={5}
                  value={description}
                  onChange={(e) => setDescription(e.currentTarget.value)}
                />

                <Select
                  label="Platform"
                  description="Limits which games can be added."
                  placeholder="All platforms"
                  data={platformOptions}
                  value={systemKey}
                  onChange={setPlatformId}
                  clearable
                  searchable
                />
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>

        {isEdit && (
          <>
            <Select
              label="Collection artwork"
              description="Search collection games for cover art or clear the selection."
              onSearchChange={setCoverSearch}
              error={covers.error?.message}
              nothingFoundMessage={covers.isFetching ? 'Searching…' : 'No matching covers'}
              placeholder="No artwork"
              clearable
              searchable
              value={coverMediaId}
              onChange={setCoverMediaId}
              data={coverOptions}
            />
            {coverMediaId && (
              <Image
                src={`/media/${coverMediaId}`}
                alt="Selected collection artwork"
                w={90}
                h={120}
                fit="cover"
                radius="md"
              />
            )}
          </>
        )}
        <Group
          justify="flex-end"
          gap="xs"
          mt="xs"
        >
          <Button
            variant="subtle"
            onClick={onClose}
            disabled={isPending}
          >
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            loading={isPending}
            disabled={!trimmedName}
            {...workspaceActionProps}
          >
            {isEdit ? 'Save changes' : 'Create collection'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
