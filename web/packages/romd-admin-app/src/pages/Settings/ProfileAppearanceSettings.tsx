import {
  Alert,
  Badge,
  Button,
  ColorInput,
  FileInput,
  Group,
  NativeSelect,
  Paper,
  ScrollArea,
  SimpleGrid,
  Skeleton,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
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

function DraftOptionForm({
  look,
  onCreated,
}: {
  look: ProfileAppearanceLook;
  onCreated: (kind: ProfileOptionKind) => void;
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
    onSuccess: ({ option }) => {
      setName('');
      setFile(null);
      onCreated(option.kind);
    },
  });

  return (
    <Stack
      component="form"
      gap="sm"
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate();
      }}
    >
      <Title
        order={3}
        className={workspace.sectionHeading}
      >
        Add an option
      </Title>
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
      <Group>
        <Button
          {...workspaceActionProps}
          type="submit"
          loading={create.isPending}
          disabled={!name.trim() || (isAccent ? !validColor : !imageValid)}
        >
          Save draft
        </Button>
      </Group>
    </Stack>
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
        order={3}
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

function PublishedOptions({
  catalog,
  tab,
  onTabChange,
  onChanged,
}: {
  catalog: AdminProfileAppearance;
  tab: ProfileOptionKind;
  onTabChange: (kind: ProfileOptionKind) => void;
  onChanged: () => void;
}) {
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
    onSettled: onChanged,
  });

  const color = catalog.defaults.look.accent.color ?? romdColors.accent;
  return (
    <Stack gap="sm">
      <Title
        order={3}
        className={workspace.sectionHeading}
      >
        Options
      </Title>
      <Tabs
        value={tab}
        onChange={(value) => {
          const kind = kinds.find((entry) => entry === value);
          if (kind) onTabChange(kind);
        }}
      >
        <Tabs.List
          aria-label="Profile option types"
          grow
        >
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
          {change.error && (
            <Alert
              role="alert"
              color="red"
              mb="sm"
            >
              {change.error.message}
            </Alert>
          )}
          <ScrollArea.Autosize
            mah={370}
            type="auto"
          >
            <Stack gap="xs">
              {catalog.options
                .filter(({ option }) => option.kind === tab)
                .map((entry) => (
                  <Paper
                    withBorder
                    p="xs"
                    key={entry.option.id}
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
                            {entry.option.builtInKey ? 'Built in' : entry.state}
                          </Text>
                        </div>
                      </Group>
                      {!entry.option.builtInKey && (
                        <Button
                          size="compact-sm"
                          variant={entry.state === 'Published' ? 'subtle' : 'light'}
                          aria-label={`${entry.state === 'Published' ? 'Retire' : 'Publish'} ${entry.option.name}`}
                          loading={
                            change.isPending && change.variables.option.id === entry.option.id
                          }
                          disabled={change.isPending}
                          onClick={() => change.mutate(entry)}
                        >
                          {entry.state === 'Published' ? 'Retire' : 'Publish'}
                        </Button>
                      )}
                    </Group>
                  </Paper>
                ))}
            </Stack>
          </ScrollArea.Autosize>
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

function ProfileAppearanceEditor() {
  const cache = useQueryClient();
  const [tab, setTab] = useState<ProfileOptionKind>('Avatar');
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
    });
  };

  return (
    <section className={workspace.panel}>
      <Stack gap="lg">
        <Title
          order={2}
          className={workspace.sectionHeading}
        >
          Profile appearance
        </Title>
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
            <SimpleGrid
              cols={{
                base: 1,
                md: 2,
              }}
              spacing="lg"
            >
              <DraftOptionForm
                look={catalog.data.defaults.look}
                onCreated={(kind) => {
                  setTab(kind);
                  refresh();
                }}
              />
              <PublishedOptions
                catalog={catalog.data}
                tab={tab}
                onTabChange={setTab}
                onChanged={refresh}
              />
            </SimpleGrid>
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
          </>
        )}
      </Stack>
    </section>
  );
}

export function ProfileAppearanceSettings() {
  const { canEditReferenceData } = usePermissions();
  return canEditReferenceData ? <ProfileAppearanceEditor /> : null;
}
