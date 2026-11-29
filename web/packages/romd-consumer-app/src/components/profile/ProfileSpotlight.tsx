import {
  Button,
  Group,
  Modal,
  Stack,
  Tabs,
  Text,
  Title,
  UnstyledButton,
  VisuallyHidden,
} from '@mantine/core';
import type {
  ConsumerProfile,
  ProfileAppearanceCatalog,
  ProfileAppearanceLook,
  ProfileAppearanceOption,
} from '@romd/consumer-api-client';
import { ProfileAvatarArt, ProfilePortrait, profileAccentStyle } from '@romd/consumer-ui';
import '@romd/consumer-ui/styles.css';
import { romdColors } from '@romd/foundation';
import { IconCheck } from '@tabler/icons-react';
import { type ReactNode, useId, useState } from 'react';
import { StatusState } from '../status/StatusState';
import classes from './ProfileSpotlight.module.css';
import { appearanceColor, legacyAppearance, resolveAppearance } from './profileAppearance';

const fields = [
  {
    key: 'avatar',
    kind: 'Avatar',
  },
  {
    key: 'accent',
    kind: 'Accent',
  },
  {
    key: 'backdrop',
    kind: 'Backdrop',
  },
] as const;

function SelectionMark() {
  return (
    <span
      className={classes.selectionMark}
      aria-hidden="true"
    >
      <IconCheck
        size={13}
        stroke={2.5}
      />
    </span>
  );
}

function AppearanceChoices({
  kind,
  options,
  selected,
  onChange,
  renderSample,
}: {
  kind: ProfileAppearanceOption['kind'];
  options: ProfileAppearanceOption[];
  selected: string;
  onChange: (option: ProfileAppearanceOption) => void;
  renderSample: (option: ProfileAppearanceOption, selected: boolean) => ReactNode;
}) {
  const group = useId();
  return (
    <fieldset
      className={classes.field}
      aria-label={kind}
    >
      <div
        className={classes.choices}
        data-kind={kind}
      >
        {options.map((option) => (
          <label
            key={option.id}
            className={classes.option}
          >
            <input
              type="radio"
              name={group}
              value={option.id}
              checked={option.id === selected}
              onChange={() => onChange(option)}
              className={classes.radio}
            />
            <span className={classes.choice}>
              {renderSample(option, option.id === selected)}
              {kind !== 'Accent' && option.id === selected && <SelectionMark />}
              <span>{option.name}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ProfileAccountAvatar({ look }: { look: ProfileAppearanceLook }) {
  const color = appearanceColor(look);
  return (
    <span
      className={classes.accountAvatar}
      style={profileAccentStyle(color)}
    >
      <ProfileAvatarArt
        art={look.avatar}
        color={color}
      />
    </span>
  );
}

function AppearanceSample({
  option,
  color,
  selected,
}: {
  option: ProfileAppearanceOption;
  color: string;
  selected: boolean;
}) {
  switch (option.kind) {
    case 'Avatar':
      return (
        <span className={classes.avatarSample}>
          <ProfileAvatarArt
            art={option}
            color={color}
          />
        </span>
      );
    case 'Accent':
      return (
        <span
          className={classes.swatch}
          style={profileAccentStyle(option.color ?? romdColors.accent)}
          aria-hidden="true"
        >
          {selected && (
            <IconCheck
              size={14}
              stroke={2.5}
            />
          )}
        </span>
      );
    case 'Backdrop':
      return (
        <span
          className={classes.backdropSample}
          aria-hidden="true"
        >
          <ProfilePortrait
            backdrop={option}
            color={color}
          />
        </span>
      );
  }
}

function StarterPacks({
  catalog,
  look,
  onPick,
}: {
  catalog: ProfileAppearanceCatalog;
  look: ProfileAppearanceLook;
  onPick: (preset: ProfileAppearanceLook) => void;
}) {
  const headingId = useId();
  const packs = catalog.starterPacks.flatMap(({ name, look: selection }) => {
    const preset = resolveAppearance(catalog, selection);
    return preset
      ? [
          {
            name,
            preset,
          },
        ]
      : [];
  });
  if (!packs.length) return null;

  return (
    <section
      className={classes.starterPacks}
      aria-labelledby={headingId}
    >
      <Title
        id={headingId}
        order={3}
        className="romd-section-heading"
      >
        Starter packs
      </Title>
      <div className={classes.packGrid}>
        {packs.map(({ name, preset }, index) => {
          const nameId = `${headingId}-pack-${index}`;
          const descriptionId = `${nameId}-look`;
          const selected = fields.every(({ key }) => look[key].id === preset[key].id);
          const color = appearanceColor(preset);
          return (
            <UnstyledButton
              key={name}
              type="button"
              className={classes.pack}
              style={profileAccentStyle(color)}
              aria-labelledby={nameId}
              aria-describedby={descriptionId}
              aria-pressed={selected}
              onClick={() => onPick(preset)}
            >
              <span
                className={classes.packPortrait}
                aria-hidden="true"
              >
                <ProfilePortrait
                  avatar={preset.avatar}
                  backdrop={preset.backdrop}
                  color={color}
                />
                <span className={classes.packAccent} />
                {selected && <SelectionMark />}
              </span>
              <span
                id={nameId}
                className={classes.packName}
              >
                {name}
              </span>
              <VisuallyHidden
                id={descriptionId}
                component="span"
              >
                {preset.avatar.name} avatar, {preset.accent.name} accent, {preset.backdrop.name}{' '}
                backdrop
              </VisuallyHidden>
            </UnstyledButton>
          );
        })}
      </div>
    </section>
  );
}

interface EditorProps {
  playerName: string;
  accountId: string;
  profile: ConsumerProfile;
  catalog: ProfileAppearanceCatalog;
  onSave: (look: ProfileAppearanceLook, revision: string) => void;
  onClose: () => void;
  saveError: Error | null;
  conflict: boolean;
  saving: boolean;
  reload: () => Promise<ConsumerProfile | undefined>;
}

function AppearanceEditor({
  playerName,
  accountId,
  profile,
  catalog,
  onSave,
  onClose,
  saveError,
  conflict,
  saving,
  reload,
}: EditorProps) {
  const [base, setBase] = useState(profile);
  const [look, setLook] = useState(profile.look);
  const [reloadFailed, setReloadFailed] = useState(false);
  const color = appearanceColor(look);
  const browserLook = base.customized ? undefined : legacyAppearance(accountId, catalog);

  const reloadProfile = async () => {
    const latest = await reload();
    setReloadFailed(!latest);
    if (latest) {
      setBase(latest);
      setLook(latest.look);
    }
  };

  const available = (
    key: (typeof fields)[number]['key'],
    kind: (typeof fields)[number]['kind'],
  ) => {
    const options = catalog.options.filter((option) => option.kind === kind);
    const original = base.look[key];
    // A retired option stays selectable while this account still has it saved.
    return options.some((option) => option.id === original.id)
      ? options
      : [
          original,
          ...options,
        ];
  };

  return (
    <fieldset
      aria-label="Player appearance"
      disabled={saving}
      className={classes.spotlight}
      style={profileAccentStyle(color)}
    >
      <Stack gap="xs">
        <figure
          className={classes.playerCard}
          aria-label="Appearance preview"
        >
          <ProfilePortrait
            avatar={look.avatar}
            backdrop={look.backdrop}
            color={color}
          />
          <figcaption
            className={classes.caption}
            aria-live="polite"
          >
            <Text className="romd-section-heading">{playerName}</Text>
            <Text className="romd-metadata">
              {look.avatar.name} · {look.accent.name} · {look.backdrop.name}
            </Text>
          </figcaption>
        </figure>
        {browserLook && (
          <Group>
            <Button
              variant="subtle"
              size="compact-sm"
              onClick={() => setLook(browserLook)}
            >
              Use this browser’s look
            </Button>
          </Group>
        )}
      </Stack>
      <Tabs
        className={classes.editor}
        defaultValue="avatar"
        keepMounted={false}
      >
        <Tabs.List
          aria-label="Appearance settings"
          grow
        >
          {fields.map(({ key, kind }) => (
            <Tabs.Tab
              key={key}
              value={key}
            >
              {kind}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {fields.map(({ key, kind }) => (
          <Tabs.Panel
            key={key}
            value={key}
          >
            <AppearanceChoices
              kind={kind}
              options={available(key, kind)}
              selected={look[key].id}
              onChange={(option) =>
                setLook({
                  ...look,
                  [key]: option,
                })
              }
              renderSample={(option, selected) => (
                <AppearanceSample
                  option={option}
                  color={color}
                  selected={selected}
                />
              )}
            />
          </Tabs.Panel>
        ))}
      </Tabs>
      <StarterPacks
        catalog={catalog}
        look={look}
        onPick={setLook}
      />
      <div className={classes.footer}>
        {saveError && (
          <Stack gap="xs">
            <Text
              size="sm"
              c="var(--romd-warning)"
              role="alert"
            >
              {saveError.message}
            </Text>
            {conflict && (
              <Button
                variant="light"
                onClick={() => void reloadProfile()}
              >
                Reload saved appearance
              </Button>
            )}
          </Stack>
        )}
        {reloadFailed && (
          <Text
            size="sm"
            role="alert"
          >
            Your saved look could not be reloaded. Try again.
          </Text>
        )}
        <Group
          justify="flex-end"
          gap="xs"
        >
          <Button
            variant="subtle"
            disabled={saving}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            loading={saving}
            disabled={conflict}
            onClick={() => onSave(look, base.revision)}
          >
            Save changes
          </Button>
        </Group>
      </div>
    </fieldset>
  );
}

type SpotlightProps = Omit<EditorProps, 'profile' | 'catalog'> & {
  opened: boolean;
  profile?: ConsumerProfile;
  catalog?: ProfileAppearanceCatalog;
  loadFailed: boolean;
  retry: () => void;
  onReturnFocus: () => void;
};

export function ProfileSpotlight({
  opened,
  profile,
  catalog,
  loadFailed,
  retry,
  onReturnFocus,
  ...editor
}: SpotlightProps) {
  return (
    <Modal
      opened={opened}
      onClose={editor.onClose}
      closeOnEscape={!editor.saving}
      closeOnClickOutside={!editor.saving}
      onExitTransitionEnd={onReturnFocus}
      returnFocus={false}
      title="Player spotlight"
      size="58rem"
      yOffset="3dvh"
      centered
      closeButtonProps={{
        'aria-label': 'Close player spotlight',
        disabled: editor.saving,
      }}
      classNames={{
        content: classes.dialog,
        header: classes.header,
        title: 'romd-page-heading',
      }}
    >
      {profile && catalog ? (
        <AppearanceEditor
          {...editor}
          profile={profile}
          catalog={catalog}
        />
      ) : loadFailed ? (
        <StatusState
          kind="error"
          message="Your appearance could not be loaded."
          onRetry={retry}
        />
      ) : (
        <StatusState
          kind="loading"
          label="Loading your appearance"
        />
      )}
    </Modal>
  );
}
