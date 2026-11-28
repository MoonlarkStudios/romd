import {
  Alert,
  Badge,
  Button,
  ColorInput,
  FileInput,
  Group,
  Modal,
  NativeSelect,
  Paper,
  SimpleGrid,
  Skeleton,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  type AdminProfileAppearance,
  type AdminProfileOption,
  createProfileAppearanceOption,
  getAdminProfileAppearance,
  type ProfileAppearanceLook,
  type ProfileAppearanceOption,
  type ProfileAppearanceSelection,
  type ProfileOptionKind,
  replaceProfileAppearanceDefaults,
  updateProfileAppearanceOption,
  uploadReferenceAsset,
} from '@romd/admin-api-client';
import { ProfileAvatarArt, ProfilePortrait, profileAccentStyle } from '@romd/consumer-ui';
import '@romd/consumer-ui/styles.css';
import { romdColors } from '@romd/foundation';
import { IconArrowLeft, IconPlus } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { apiError } from '../../components/Administration/apiError';
import workspace from '../../components/Workspace/Workspace.module.css';
import { workspaceActionProps } from '../../components/Workspace/workspaceActions';
import { ifMatch } from '../../hooks/api/titleConflict';
import { usePermissions } from '../../hooks/usePermissions';
import classes from './ProfileAppearanceSettings.module.css';

const queryKey = [
  'server',
  'profile-appearance',
] as const;
const kinds = [
  'Avatar',
  'Accent',
  'Backdrop',
] as const;
const maxImageSize = 2 * 1024 * 1024;

function getSelection({
  avatar,
  accent,
  backdrop,
}: ProfileAppearanceLook): ProfileAppearanceSelection {
  return {
    avatarId: avatar.id,
    accentId: accent.id,
    backdropId: backdrop.id,
  };
}

function useFilePreview(file: File | null) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!file) {
      setUrl(undefined);
      return;
    }
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [
    file,
  ]);
  return url;
}

function DraftOptionModal({
  look,
  opened,
  onClose,
  onExited,
  onCreated,
}: {
  look: ProfileAppearanceLook;
  opened: boolean;
  onClose: () => void;
  onExited: () => void;
  onCreated: (entry: AdminProfileOption) => Promise<void>;
}) {
  const [kind, setKind] = useState<ProfileOptionKind>('Avatar');
  const [name, setName] = useState('');
  const [color, setColor] = useState(romdColors.accent as string);
  const [file, setFile] = useState<File | null>(null);
  const preview = useFilePreview(file);
  const isAccent = kind === 'Accent';
  const validColor = /^#[a-f0-9]{6}$/i.test(color);
  const imageValid =
    file &&
    [
      'image/png',
      'image/webp',
    ].includes(file.type) &&
    file.size <= maxImageSize;
  const activeColor = isAccent && validColor ? color : (look.accent.color ?? romdColors.accent);
  const canSave = Boolean(name.trim() && (isAccent ? validColor : imageValid));
  const create = useMutation({
    mutationFn: async () => {
      let assetHash: string | undefined;
      if (!isAccent && file) {
        const uploaded = await uploadReferenceAsset({
          body: file,
          headers: {
            'Content-Type': file.type,
          },
        });
        if (!uploaded.data)
          throw new Error(apiError(uploaded.error, 'The image could not be uploaded.'));
        assetHash = uploaded.data;
      }
      const result = await createProfileAppearanceOption({
        body: {
          kind,
          name: name.trim(),
          color: isAccent ? color : undefined,
          assetHash,
        },
      });
      if (!result.data) throw new Error(apiError(result.error, 'The draft could not be saved.'));
      return result.data;
    },
    onSuccess: onCreated,
  });

  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (!create.isPending) onClose();
      }}
      onExitTransitionEnd={() => {
        setKind('Avatar');
        setName('');
        setColor(romdColors.accent);
        setFile(null);
        create.reset();
        onExited();
      }}
      title="Add an option"
      centered
      returnFocus={false}
      closeOnEscape={!create.isPending}
      closeOnClickOutside={!create.isPending}
      closeButtonProps={{
        disabled: create.isPending,
      }}
    >
      <Stack
        component="form"
        gap="sm"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave && !create.isPending) create.mutate();
        }}
      >
        <NativeSelect
          label="Option type"
          data={[
            ...kinds,
          ]}
          value={kind}
          disabled={create.isPending}
          onChange={(event) => {
            const choice = kinds.find((value) => value === event.currentTarget.value);
            if (choice) setKind(choice);
            setFile(null);
            create.reset();
          }}
        />
        <TextInput
          label="Name"
          required
          maxLength={48}
          value={name}
          disabled={create.isPending}
          onChange={(event) => setName(event.currentTarget.value)}
        />
        {isAccent ? (
          <ColorInput
            label="Accent color"
            format="hex"
            required
            value={color}
            onChange={setColor}
            disabled={create.isPending}
          />
        ) : (
          <FileInput
            label={`${kind} image`}
            description="PNG or WebP, up to 2 MiB"
            accept="image/png,image/webp"
            value={file}
            onChange={setFile}
            disabled={create.isPending}
            clearable
            error={file && !imageValid ? 'Choose a PNG or WebP image up to 2 MiB.' : undefined}
          />
        )}
        <div className={classes.preview}>
          <ProfilePortrait
            avatar={look.avatar}
            backdrop={look.backdrop}
            color={activeColor}
            avatarPreviewUrl={kind === 'Avatar' ? preview : undefined}
            backdropPreviewUrl={kind === 'Backdrop' ? preview : undefined}
          />
          <div className={classes.previewCaption}>
            <Text
              size="sm"
              fw={600}
            >
              {name.trim() || 'Player preview'}
            </Text>
            <span
              className={classes.headerAvatar}
              style={profileAccentStyle(activeColor)}
            >
              {kind === 'Avatar' && preview ? (
                <img
                  src={preview}
                  alt=""
                />
              ) : (
                <ProfileAvatarArt
                  art={look.avatar}
                  color={activeColor}
                />
              )}
            </span>
          </div>
        </div>
        {create.error && (
          <Alert
            color="red"
            role="alert"
          >
            {create.error.message}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button
            variant="subtle"
            disabled={create.isPending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            {...workspaceActionProps}
            type="submit"
            loading={create.isPending}
            disabled={!canSave}
          >
            Save draft
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

const defaultFields = [
  {
    kind: 'Avatar',
    key: 'avatarId',
  },
  {
    kind: 'Accent',
    key: 'accentId',
  },
  {
    kind: 'Backdrop',
    key: 'backdropId',
  },
] as const;

function DefaultsEditor({
  catalog,
  onSaved,
}: {
  catalog: AdminProfileAppearance;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<{
    look: ProfileAppearanceSelection;
    revision: string;
  } | null>(null);
  const selection = draft?.look ?? getSelection(catalog.defaults.look);
  const published = catalog.options
    .filter(({ state }) => state === 'Published')
    .map(({ option }) => option);
  const save = useMutation({
    mutationFn: async ({ look, revision }: NonNullable<typeof draft>) => {
      const result = await replaceProfileAppearanceDefaults({
        body: look,
        headers: ifMatch(revision),
      });
      if (!result.data)
        throw new Error(apiError(result.error, 'The starting look could not be saved.'));
      return result.data;
    },
    onSuccess: () => {
      setDraft(null);
      onSaved();
    },
  });

  return (
    <Stack
      component="form"
      gap="sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft) save.mutate(draft);
      }}
    >
      <Title
        order={2}
        className={workspace.sectionHeading}
      >
        Starting look
      </Title>
      <Text
        size="sm"
        c="dimmed"
      >
        Used for accounts that haven’t saved their own appearance.
      </Text>
      <SimpleGrid
        cols={{
          base: 1,
          sm: 3,
        }}
        spacing="sm"
      >
        {defaultFields.map(({ kind, key }) => (
          <NativeSelect
            key={key}
            label={kind}
            value={selection[key]}
            disabled={save.isPending}
            data={published
              .filter((option) => option.kind === kind)
              .map(({ id, name }) => ({
                value: id,
                label: name,
              }))}
            onChange={(event) =>
              setDraft({
                look: {
                  ...selection,
                  [key]: event.currentTarget.value,
                },
                revision: draft?.revision ?? catalog.defaults.revision,
              })
            }
          />
        ))}
      </SimpleGrid>
      {save.error && (
        <Alert
          role="alert"
          color="red"
        >
          {save.error.message}
        </Alert>
      )}
      <Group gap="xs">
        <Button
          {...workspaceActionProps}
          type="submit"
          loading={save.isPending}
          disabled={!draft}
        >
          Save starting look
        </Button>
        {draft && (
          <Button
            variant="subtle"
            disabled={save.isPending}
            onClick={() => {
              setDraft(null);
              save.reset();
              onSaved();
            }}
          >
            Reset
          </Button>
        )}
      </Group>
    </Stack>
  );
}

function OptionArtwork({ option, color }: { option: ProfileAppearanceOption; color: string }) {
  if (option.kind === 'Avatar')
    return (
      <ProfileAvatarArt
        art={option}
        color={color}
      />
    );
  if (option.kind === 'Accent') {
    return (
      <span
        className={classes.swatch}
        style={profileAccentStyle(option.color ?? color)}
        aria-hidden="true"
      />
    );
  }
  return (
    <ProfilePortrait
      backdrop={option}
      color={color}
    />
  );
}

function OptionRow({
  entry,
  color,
  action,
}: {
  entry: AdminProfileOption;
  color: string;
  action?: ReactNode;
}) {
  return (
    <Paper
      withBorder
      p="xs"
    >
      <Group
        justify="space-between"
        gap="xs"
      >
        <Group
          gap="xs"
          miw={0}
          wrap="nowrap"
        >
          <span
            className={classes.optionArt}
            aria-hidden="true"
          >
            <OptionArtwork
              option={entry.option}
              color={color}
            />
          </span>
          <div className={classes.optionName}>
            <Text
              size="sm"
              fw={600}
            >
              {entry.option.name}
            </Text>
            <Text
              size="xs"
              c="dimmed"
            >
              {entry.option.builtInKey
                ? 'Built in'
                : entry.state === 'Draft'
                  ? entry.option.kind
                  : entry.state}
            </Text>
          </div>
        </Group>
        {action}
      </Group>
    </Paper>
  );
}

function draftPublishButtonId(id: string) {
  return `publish-profile-draft-${id}`;
}

function ProfileOptions({
  catalog,
  tab,
  onTabChange,
  onUpdated,
  onSettled,
}: {
  catalog: AdminProfileAppearance;
  tab: ProfileOptionKind;
  onTabChange: (kind: ProfileOptionKind) => void;
  onUpdated: (entry: AdminProfileOption) => Promise<void>;
  onSettled: () => void;
}) {
  const optionsHeading = useRef<HTMLHeadingElement>(null);
  const change = useMutation({
    mutationFn: async ({ option, state, revision }: AdminProfileOption) => {
      const result = await updateProfileAppearanceOption({
        path: {
          id: option.id,
        },
        body: {
          state: state === 'Published' ? 'Retired' : 'Published',
        },
        headers: ifMatch(revision),
      });
      if (!result.data) throw new Error(apiError(result.error, 'The option could not be updated.'));
      return result.data;
    },
    onSuccess: async (entry, previous) => {
      await onUpdated(entry);
      if (entry.state === 'Published') {
        notifications.show({
          color: 'green',
          message: `${entry.option.name} is now available in Spotlight.`,
        });
      }
      if (previous.state === 'Draft') optionsHeading.current?.focus();
    },
    onSettled,
  });

  const color = catalog.defaults.look.accent.color ?? romdColors.accent;
  // The server returns options in creation order. Put the most recent drafts within reach.
  const drafts = catalog.options.filter(({ state }) => state === 'Draft').reverse();
  const options = catalog.options.filter(
    ({ state, option }) => state !== 'Draft' && option.kind === tab,
  );
  const changeButton = (entry: AdminProfileOption) => {
    const verb = entry.state === 'Published' ? 'Retire' : 'Publish to players';
    return (
      <Button
        {...workspaceActionProps}
        id={entry.state === 'Draft' ? draftPublishButtonId(entry.option.id) : undefined}
        size="compact-sm"
        variant={entry.state === 'Published' ? 'subtle' : 'light'}
        aria-label={`${verb}: ${entry.option.name}`}
        loading={change.isPending && change.variables.option.id === entry.option.id}
        disabled={change.isPending}
        onClick={() => change.mutate(entry)}
      >
        {verb}
      </Button>
    );
  };

  return (
    <>
      {change.error && (
        <Alert
          role="alert"
          color="red"
        >
          {change.error.message}
        </Alert>
      )}
      {drafts.length > 0 && (
        <section
          className={workspace.panel}
          aria-labelledby="profile-drafts-heading"
        >
          <Stack gap="sm">
            <Title
              id="profile-drafts-heading"
              order={2}
              className={workspace.sectionHeading}
            >
              Drafts
            </Title>
            {drafts.map((entry) => (
              <OptionRow
                key={entry.option.id}
                entry={entry}
                color={color}
                action={changeButton(entry)}
              />
            ))}
          </Stack>
        </section>
      )}
      <section
        className={workspace.panel}
        aria-labelledby="profile-options-heading"
      >
        <Stack gap="sm">
          <Title
            id="profile-options-heading"
            ref={optionsHeading}
            tabIndex={-1}
            order={2}
            className={workspace.sectionHeading}
          >
            Options
          </Title>
          <Tabs
            value={tab}
            classNames={{
              list: workspace.tabsList,
              tab: workspace.tab,
            }}
            onChange={(value) => {
              const kind = kinds.find((entry) => entry === value);
              if (kind) onTabChange(kind);
            }}
          >
            <Tabs.List aria-label="Profile option types">
              {kinds.map((kind) => (
                <Tabs.Tab
                  key={kind}
                  value={kind}
                >
                  {kind}s
                </Tabs.Tab>
              ))}
            </Tabs.List>
            <Tabs.Panel
              value={tab}
              pt="sm"
            >
              <SimpleGrid
                minColWidth="min(100%, 15rem)"
                spacing="xs"
              >
                {options.map((entry) => (
                  <OptionRow
                    key={entry.option.id}
                    entry={entry}
                    color={color}
                    action={!entry.option.builtInKey && changeButton(entry)}
                  />
                ))}
              </SimpleGrid>
            </Tabs.Panel>
          </Tabs>
        </Stack>
      </section>
    </>
  );
}

function ProfileAppearanceEditor() {
  const cache = useQueryClient();
  const [tab, setTab] = useState<ProfileOptionKind>('Avatar');
  const [adding, setAdding] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const draftToFocus = useRef<string>(null);
  const catalog = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const result = await getAdminProfileAppearance({
        signal,
      });
      if (!result.data) throw new Error('The appearance catalog could not be loaded.');
      return result.data;
    },
  });
  const refresh = () => {
    void cache.invalidateQueries({
      queryKey,
      exact: true,
    });
  };
  const recordOption = async (entry: AdminProfileOption) => {
    await cache.cancelQueries({
      queryKey,
      exact: true,
    });
    cache.setQueryData<AdminProfileAppearance>(queryKey, (current) => {
      if (!current) return current;
      const index = current.options.findIndex(({ option }) => option.id === entry.option.id);
      const options = current.options.slice();
      if (index < 0) options.push(entry);
      else options[index] = entry;
      return {
        ...current,
        options,
      };
    });
  };

  return (
    <Stack
      className={workspace.page}
      gap="lg"
    >
      <div className={workspace.hero}>
        <Button
          component={Link}
          to="/settings"
          variant="subtle"
          color="gray"
          leftSection={<IconArrowLeft size={15} />}
          px={0}
        >
          Settings
        </Button>
        <Group
          justify="space-between"
          align="center"
        >
          <Title
            order={1}
            className={workspace.heading}
          >
            Profile appearance
          </Title>
          {catalog.data && (
            <Button
              {...workspaceActionProps}
              ref={addButton}
              leftSection={<IconPlus size={16} />}
              onClick={() => setAdding(true)}
            >
              Add option
            </Button>
          )}
        </Group>
      </div>
      {catalog.isPending ? (
        <Skeleton height={160} />
      ) : !catalog.data ? (
        <Alert
          role="alert"
          color="red"
        >
          {catalog.error?.message}
          <Button
            variant="subtle"
            loading={catalog.isFetching}
            onClick={() => void catalog.refetch()}
          >
            Retry
          </Button>
        </Alert>
      ) : (
        <>
          <ProfileOptions
            catalog={catalog.data}
            tab={tab}
            onTabChange={setTab}
            onUpdated={recordOption}
            onSettled={refresh}
          />
          <section className={workspace.panel}>
            <Stack gap="lg">
              <DefaultsEditor
                catalog={catalog.data}
                onSaved={refresh}
              />
              {catalog.data.starterPacks.length > 0 && (
                <Group gap="xs">
                  <Text size="sm">Starter packs</Text>
                  {catalog.data.starterPacks.map(({ name }) => (
                    <Badge
                      variant="light"
                      key={name}
                    >
                      {name}
                    </Badge>
                  ))}
                </Group>
              )}
            </Stack>
          </section>
          <DraftOptionModal
            opened={adding}
            look={catalog.data.defaults.look}
            onClose={() => setAdding(false)}
            onExited={() => {
              const id = draftToFocus.current;
              draftToFocus.current = null;
              const draft = id ? document.getElementById(draftPublishButtonId(id)) : null;
              (draft ?? addButton.current)?.focus();
            }}
            onCreated={async (entry) => {
              await recordOption(entry);
              draftToFocus.current = entry.option.id;
              setTab(entry.option.kind);
              setAdding(false);
              refresh();
              notifications.show({
                color: 'green',
                message: `${entry.option.name} saved as a draft.`,
              });
            }}
          />
        </>
      )}
    </Stack>
  );
}

export function ProfileAppearanceSettings() {
  const { canEditReferenceData } = usePermissions();
  return canEditReferenceData ? <ProfileAppearanceEditor /> : null;
}
