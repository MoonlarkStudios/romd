import { Alert, Anchor, Button, Group, Modal, Select, Stack, Text, TextInput } from '@mantine/core';
import type { Dat } from '@romd/admin-api-client';
import { useState } from 'react';
import { Link } from 'react-router';
import { useAssignDatPlatform } from '../../hooks/api/useDats';
import { useCreatePlatform } from '../../hooks/api/usePlatformManagement';
import { useReferenceCompanies } from '../../hooks/api/useReferenceCompanies';
import { suggestSystemKey } from '../../utils/systemKey';
import type { OnAssigned } from './useRoutingResults';

export interface NewSystemModalProps {
  /** The unrouted DAT that prompted system creation */
  target: Dat;
  /** Whether to save the DAT header name as an alias after assignment */
  rememberAlias: boolean;
  onClose: () => void;
  onAssigned: OnAssigned;
}

/**
 * Creates a system and routes the prompting DAT to it in one step.
 * The DAT header name seeds the system name and short name.
 */
export function NewSystemModal({
  target,
  rememberAlias,
  onClose,
  onAssigned,
}: NewSystemModalProps) {
  const [name, setName] = useState(target.name);
  const [shortName, setShortName] = useState(() => suggestSystemKey(target.name));
  const [shortNameEdited, setShortNameEdited] = useState(false);
  const [manufacturer, setManufacturer] = useState<string | null>(null);
  const companies = useReferenceCompanies(true);

  const createMutation = useCreatePlatform();
  const assignMutation = useAssignDatPlatform();
  const created = createMutation.data;
  const isWorking = createMutation.isPending || assignMutation.isPending;

  const handleNameChange = (value: string) => {
    setName(value);
    if (!shortNameEdited) {
      setShortName(suggestSystemKey(value));
    }
  };

  const handleCreate = () => {
    if (isWorking || !name.trim() || !shortName.trim()) return;

    const assign = (system: NonNullable<typeof created>) => {
      assignMutation.mutate(
        {
          datId: target.id,
          systemKey: system.key,
        },
        {
          onSuccess: () => {
            onAssigned(target, system, rememberAlias && system.name !== target.name);
            onClose();
          },
        },
      );
    };
    if (created) {
      assign(created);
      return;
    }
    createMutation.mutate(
      {
        name: name.trim(),
        shortName: shortName.trim(),
        manufacturerKey: manufacturer ?? undefined,
      },
      {
        onSuccess: assign,
      },
    );
  };

  return (
    <Modal
      withCloseButton={!isWorking}
      opened
      onClose={() => {
        if (!isWorking) onClose();
      }}
      title={created ? 'Assign catalog' : 'New System'}
      centered
      closeOnClickOutside={!isWorking}
      closeOnEscape={!isWorking}
    >
      <Stack gap="md">
        {created ? (
          <Alert
            color={assignMutation.isError ? 'orange' : 'teal'}
            title={`${created.name} was created`}
          >
            {assignMutation.isError ? (
              <Stack gap="xs">
                <Text size="sm">
                  Could not assign {target.name}. Retry the assignment or choose another system in
                  the queue.
                </Text>
                <Anchor
                  component={Link}
                  size="sm"
                  to={`/systems/${created.key}`}
                >
                  View {created.name}
                </Anchor>
              </Stack>
            ) : (
              'Assigning the catalog…'
            )}
          </Alert>
        ) : (
          <>
            <Text
              size="sm"
              c="dimmed"
            >
              Creates a system and routes{' '}
              <Text
                component="span"
                fw={600}
              >
                {target.name}
              </Text>{' '}
              to it.
            </Text>
            <TextInput
              label="Name"
              value={name}
              onChange={(e) => handleNameChange(e.currentTarget.value)}
              placeholder="Super Nintendo Entertainment System"
              required
              disabled={isWorking}
              data-autofocus
            />
            <TextInput
              label="System key"
              description="Start with local- and use lowercase letters, numbers, or hyphens. This key is permanent."
              disabled={isWorking}
              value={shortName}
              onChange={(e) => {
                setShortName(e.currentTarget.value);
                setShortNameEdited(true);
              }}
              placeholder="local-my-system"
              required
            />
            <Select
              label="Manufacturer"
              value={manufacturer}
              onChange={setManufacturer}
              data={(companies.data ?? []).map((company) => ({
                value: company.key,
                label: company.name,
              }))}
              placeholder={
                companies.isPending ? 'Loading companies…' : 'Select a company (optional)'
              }
              disabled={isWorking || companies.isPending}
              error={companies.isError ? 'Companies could not be loaded. Try again.' : undefined}
              searchable
              clearable
            />
            {companies.isError && (
              <Button
                variant="subtle"
                onClick={() => void companies.refetch()}
              >
                Retry companies
              </Button>
            )}
            {createMutation.isError && (
              <Alert
                color="red"
                title="Could not create system"
              >
                {createMutation.error.message}
              </Alert>
            )}
          </>
        )}
        <Group
          justify="flex-end"
          gap="sm"
        >
          <Button
            variant="subtle"
            onClick={onClose}
            disabled={isWorking}
          >
            {created ? 'Close' : 'Cancel'}
          </Button>
          <Button
            onClick={handleCreate}
            loading={isWorking}
            disabled={
              !name.trim() ||
              !/^local-[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(shortName) ||
              shortName.length > 50
            }
          >
            {created ? 'Retry assignment' : 'Create & Assign'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
