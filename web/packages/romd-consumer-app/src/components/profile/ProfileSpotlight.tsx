import { Button, Group, Modal, Stack, Tabs, Text, UnstyledButton } from '@mantine/core';
import type {
  ConsumerProfile,
  ProfileAppearanceCatalog,
  ProfileAppearanceLook,
  ProfileAppearanceOption,
} from '@romd/consumer-api-client';
import { ProfileAvatarArt, ProfilePortrait, profileAccentStyle } from '@romd/consumer-ui';
import '@romd/consumer-ui/styles.css';
import { romdColors } from '@romd/foundation';
import wordmark from '@romd/foundation/brand/romd-wordmark-cream.svg';
import { IconArrowBackUp, IconArrowsShuffle, IconCheck } from '@tabler/icons-react';
import { useId, useState } from 'react';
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
  color,
}: {
  kind: ProfileAppearanceOption['kind'];
  options: ProfileAppearanceOption[];
  selected: string;
  onChange: (option: ProfileAppearanceOption) => void;
  color: string;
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
              data-controller-label={option.name}
              data-controller-select="Choose"
              className={classes.radio}
            />
            <span className={classes.choice}>
              <AppearanceSample
                option={option}
                color={color}
              />
              {option.id === selected && <SelectionMark />}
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

function AppearanceSample({ option, color }: { option: ProfileAppearanceOption; color: string }) {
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
        />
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
  packs,
  look,
  onPick,
}: {
  packs: {
    name: string;
    preset: ProfileAppearanceLook;
  }[];
  look: ProfileAppearanceLook;
  onPick: (preset: ProfileAppearanceLook) => void;
}) {
  const headingId = useId();
  return (
    <section
      className={classes.packGrid}
      aria-label="Starter packs"
    >
      {packs.map(({ name, preset }, index) => {
        const nameId = `${headingId}-pack-${index}`;
        const descriptionId = `${nameId}-look`;
        const selected = matches(look, preset);
        const color = appearanceColor(preset);
        return (
          <UnstyledButton
            key={name}
            type="button"
            className={classes.pack}
            style={profileAccentStyle(color)}
            aria-labelledby={nameId}
            aria-describedby={descriptionId}
            data-controller-label={name}
            data-controller-select="Apply preset"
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
              {selected && <SelectionMark />}
            </span>
            <span className={classes.packText}>
              <span
                id={nameId}
                className={classes.packName}
              >
                {name}
              </span>
              <span
                className={classes.packDescription}
                id={descriptionId}
              >
                {preset.avatar.name} · {preset.accent.name} · {preset.backdrop.name}
              </span>
            </span>
          </UnstyledButton>
        );
      })}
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

type SpotlightProps = Omit<EditorProps, 'profile' | 'catalog'> & {
  opened: boolean;
  profile?: ConsumerProfile;
  catalog?: ProfileAppearanceCatalog;
  loadFailed: boolean;
  retry: () => void;
  onReturnFocus: () => void;
};

function matches(a: ProfileAppearanceLook, b: ProfileAppearanceLook) {
  return fields.every(({ key }) => a[key].id === b[key].id);
}

// The catalog can arrive after Mantine initially focuses the loading dialog.
function focusEditorTab(tab: HTMLButtonElement | null) {
  if (document.documentElement.dataset.navigationInput)
    tab?.focus({
      preventScroll: true,
    });
}

function AppearanceEditor({
  playerName,
  accountId,
  profile: base,
  catalog,
  onSave,
  onClose,
  saveError,
  conflict,
  saving,
  reload,
  history,
  onChange,
  confirming,
  keepEditing,
  discard,
}: EditorProps & {
  history: ProfileAppearanceLook[];
  onChange: (history: ProfileAppearanceLook[]) => void;
  confirming: boolean;
  keepEditing: () => void;
  discard: () => void;
}) {
  const [reloadFailed, setReloadFailed] = useState(false);
  const look = history.at(-1) ?? base.look;
  const color = appearanceColor(look);
  const browserLook = base.customized ? undefined : legacyAppearance(accountId, catalog);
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
  const available = (key: keyof ProfileAppearanceLook, kind: ProfileAppearanceOption['kind']) => {
    const options = catalog.options.filter((option) => option.kind === kind);
    // A retired option stays selectable while this account still has it saved.
    const original = base.look[key];
    return options.some((option) => option.id === original.id)
      ? options
      : [
          original,
          ...options,
        ];
  };
  const pick = (next: ProfileAppearanceLook) => {
    if (!matches(next, look))
      onChange([
        ...history,
        next,
      ]);
  };
  const alternatives = fields.map(({ key, kind }) => ({
    key,
    options: catalog.options.filter((option) => option.kind === kind && option.id !== look[key].id),
  }));
  const shuffle = () => {
    const next = {
      ...look,
    };
    for (const { key, options } of alternatives) {
      if (options.length) next[key] = options[Math.floor(Math.random() * options.length)];
    }
    pick(next);
  };
  return (
    <>
      <fieldset
        disabled={saving || confirming}
        aria-label="Player appearance"
        className={classes.spotlight}
        style={profileAccentStyle(color)}
      >
        <div className={classes.preview}>
          <figure
            className={classes.playerCard}
            aria-label="Appearance preview"
          >
            <ProfilePortrait
              avatar={look.avatar}
              backdrop={look.backdrop}
              color={color}
            />
            <img
              className={classes.wordmark}
              src={wordmark}
              alt=""
            />
            <figcaption
              className={classes.caption}
              aria-live="polite"
            >
              <div>
                <div className="romd-section-heading">{playerName}</div>
                <div className={classes.summary}>
                  {look.avatar.name} · {look.accent.name} · {look.backdrop.name}
                </div>
              </div>
              <ProfileAccountAvatar look={look} />
            </figcaption>
          </figure>
          {browserLook && (
            <Button
              variant="subtle"
              size="compact-sm"
              onClick={() => pick(browserLook)}
            >
              Use this browser’s look
            </Button>
          )}
        </div>
        <Tabs
          className={classes.editor}
          defaultValue="avatar"
          keepMounted={false}
          data-appearance-tabs
        >
          <Tabs.List aria-label="Appearance settings">
            {fields.map(({ key, kind }) => (
              <Tabs.Tab
                key={key}
                value={key}
                ref={key === 'avatar' ? focusEditorTab : undefined}
                data-controller-default={key === 'avatar' || undefined}
                data-autofocus={key === 'avatar' || undefined}
              >
                {kind}
              </Tabs.Tab>
            ))}
            {!!packs.length && <Tabs.Tab value="presets">Presets</Tabs.Tab>}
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
                  pick({
                    ...look,
                    [key]: option,
                  })
                }
                color={color}
              />
            </Tabs.Panel>
          ))}
          {!!packs.length && (
            <Tabs.Panel value="presets">
              <StarterPacks
                packs={packs}
                look={look}
                onPick={pick}
              />
            </Tabs.Panel>
          )}
        </Tabs>
      </fieldset>
      <div className={classes.footer}>
        {confirming ? (
          <Group
            gap="xs"
            className={classes.actions}
          >
            <strong className={classes.prompt}>Discard changes?</strong>
            <Button
              variant="default"
              ref={(node) => {
                node?.focus();
              }}
              data-controller-default
              onClick={keepEditing}
            >
              Keep editing
            </Button>
            <Button
              color="red"
              onClick={discard}
            >
              Discard
            </Button>
          </Group>
        ) : (
          <>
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
                    onClick={async () => setReloadFailed(!(await reload()))}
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
              gap="xs"
              className={classes.actions}
            >
              <Button
                variant="default"
                leftSection={<IconArrowsShuffle size={19} />}
                disabled={saving || !alternatives.some(({ options }) => options.length)}
                onClick={shuffle}
              >
                Shuffle
              </Button>
              <Button
                variant="subtle"
                color="gray"
                aria-label="Undo"
                disabled={saving || !history.length}
                onClick={() => onChange(history.slice(0, -1))}
              >
                <IconArrowBackUp size={19} />
                <span className={classes.undo}>Undo</span>
              </Button>
              <Button
                variant="subtle"
                color="gray"
                className={classes.cancel}
                disabled={saving}
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button
                loading={saving}
                disabled={conflict || matches(look, base.look)}
                onClick={() => onSave(look, base.revision)}
              >
                Save changes
              </Button>
            </Group>
          </>
        )}
      </div>
    </>
  );
}

export function ProfileSpotlight({
  opened,
  profile,
  catalog,
  loadFailed,
  retry,
  onReturnFocus,
  onClose,
  reload,
  ...editor
}: SpotlightProps) {
  // Pin the revision at the first edit. A background refetch must not advance
  // If-Match under a draft or replace the saved look that Undo returns to.
  const [draft, setDraft] = useState<{
    base: ConsumerProfile;
    history: ProfileAppearanceLook[];
  }>();
  const [confirming, setConfirming] = useState(false);
  const base = draft?.base ?? profile;
  const last = draft?.history.at(-1);
  const requestClose = () => {
    if (editor.saving) return;
    if (confirming) setConfirming(false);
    else if (last && base && !matches(last, base.look)) setConfirming(true);
    else onClose();
  };
  return (
    <Modal
      opened={opened}
      onClose={requestClose}
      closeOnEscape={!editor.saving}
      closeOnClickOutside={!editor.saving}
      onExitTransitionEnd={onReturnFocus}
      returnFocus={false}
      title="Edit player card"
      size="64rem"
      yOffset="3dvh"
      centered
      closeButtonProps={{
        'aria-label': 'Close player card editor',
        disabled: editor.saving,
      }}
      overlayProps={{
        blur: 10,
        backgroundOpacity: 0.72,
      }}
      classNames={{
        inner: classes.inner,
        content: classes.dialog,
        header: classes.header,
        body: classes.body,
        title: 'romd-page-heading',
      }}
    >
      {base && catalog ? (
        <AppearanceEditor
          {...editor}
          profile={base}
          catalog={catalog}
          history={draft?.history ?? []}
          onChange={(history) =>
            setDraft({
              base,
              history,
            })
          }
          confirming={confirming}
          keepEditing={() => setConfirming(false)}
          discard={onClose}
          onClose={requestClose}
          reload={async () => {
            const latest = await reload();
            if (latest)
              setDraft({
                base: latest,
                history: [],
              });
            return latest;
          }}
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
