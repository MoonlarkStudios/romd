import { Button, Group, Stack, Text, Title } from '@mantine/core';
import { getConsumerServerIdentity } from '@romd/consumer-api-client';
import { systemKeys } from '@romd/foundation/catalog';
import {
  IconArrowLeft,
  IconChevronRight,
  IconDeviceGamepad2,
  IconDeviceTv,
  IconKeyboard,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import { TestControllerButton } from '../components/controls/ControllerTester';
import { topLayer } from '../components/navigation/spatialNavigation';
import { FaceButtonGlyph } from '../components/player/PadGlyphs';
import { PlayerControls } from '../components/player/PlayerControls';
import shell from '../components/player/PlayerShell.module.css';
import { useBindingEditor } from '../components/player/useBindingEditor';
import {
  type MenuPadInput,
  selectMenuFocus,
  stepControlRow,
  stepMenuFocus,
  useForegroundGamepad,
} from '../components/player/useMenuGamepad';
import { StatusState } from '../components/status/StatusState';
import { useAuth } from '../contexts/AuthContext';
import { accountBindings, controlSystems, shortcutTarget } from '../controls/account';
import { editorBindings } from '../controls/editor';
import {
  type ControlProfile,
  controlAccount,
  controlProfile,
  controlsPrefix,
  editControls,
  gameOverrides,
  inheritControls,
  readControls,
} from '../controls/profiles';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useHistoryBack } from '../hooks/useHistoryBack';
import classes from './PlayerControlSettings.module.css';

export function PlayerControlSettings() {
  useDocumentTitle('Player controls');
  const { user } = useAuth();
  const account = useQuery({
    queryKey: [
      'consumer',
      'player-controls',
      user?.id,
    ],
    enabled: !!user?.id,
    queryFn: async ({ signal }) => {
      const { data } = await getConsumerServerIdentity({
        signal,
      });
      if (!data?.instanceId || !user?.id) throw new Error('Missing account');
      return controlAccount(data.instanceId, user.id);
    },
  });
  const leave = useHistoryBack('/');
  useForegroundGamepad(account.isError || !account.data || !user, (input) => {
    if (topLayer()) return;
    if (input === 'back') leave();
    if (input === 'select' && account.isError && !account.isFetching) void account.refetch();
  });
  if (account.isError)
    return (
      <StatusState
        kind="error"
        message="Couldn’t load player controls."
        onRetry={() => void account.refetch()}
      />
    );
  if (!account.data || !user)
    return (
      <StatusState
        kind="loading"
        label="Loading player controls…"
      />
    );
  return (
    <Settings
      key={account.data}
      account={account.data}
      leave={leave}
    />
  );
}

type System = (typeof controlSystems)[number] | typeof shortcutTarget;
interface Target {
  system: System;
  profile: ControlProfile;
}

function listTargets(account: string) {
  const systems = controlSystems.map((system) => ({
    system,
    profile: controlProfile(account, system.key),
  }));
  const games: Target[] = [];
  try {
    for (const { system, profile } of systems) {
      for (const { id, name } of gameOverrides(profile))
        games.push({
          system,
          profile: controlProfile(account, system.key, {
            id,
            name,
          }),
        });
    }
    return {
      systems,
      games,
      unavailable: false,
    };
  } catch {
    return {
      systems,
      games,
      unavailable: true,
    };
  }
}

function Settings({ account, leave }: { account: string; leave: () => void }) {
  const [targets, setTargets] = useState(() => listTargets(account));
  const [target, setTarget] = useState<Target>(
    () => targets.systems.find((item) => item.system.key === systemKeys.Nes) ?? targets.systems[0],
  );
  const [selection, setSelection] = useState(() => readControls(target.profile));
  const [player, setPlayer] = useState(0);
  const [opened, setOpened] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLElement>(null);
  const editor = useBindingEditor('any');
  const bindings = accountBindings(target.system.key, selection);
  const shortcuts = editor.testing
    ? readControls(controlProfile(account, shortcutTarget.key))
    : null;
  const testShortcuts = shortcuts
    ? accountBindings(shortcutTarget.key, {
        ...shortcuts,
        layout: shortcuts.layout ?? selection.legacyShortcuts ?? null,
      })
    : undefined;
  const focusList = useCallback(
    () => list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus(),
    [],
  );
  useEffect(() => {
    const mode = document.documentElement.dataset.navigationInput;
    if (mode !== 'controller' && mode !== 'arrows') return;
    // The Account menu can still be fading out while this route mounts.
    const layer = topLayer();
    if (
      !layer ||
      (layer.matches('[role="menu"]') &&
        !document.querySelector('[aria-haspopup="menu"][aria-expanded="true"]'))
    )
      focusList();
  }, [
    focusList,
  ]);
  const focusPane = () =>
    pane.current
      ?.querySelector<HTMLButtonElement>('[data-actions="players"] [aria-pressed="true"]')
      ?.focus();

  const open = (next: Target) => {
    setTarget(next);
    setSelection(readControls(next.profile));
    setPlayer(0);
    setOpened(true);
    requestAnimationFrame(focusPane);
  };
  const back = () => {
    if (editor.edit) return editor.cancel();
    setOpened(false);
    requestAnimationFrame(focusList);
  };
  const cancelEdit = useEffectEvent(editor.cancel);
  useEffect(() => {
    const refresh = () => {
      const next = listTargets(account);
      setTargets(next);
      const selected = readControls(target.profile);
      if (target.profile.game && !selected.override) {
        cancelEdit();
        setTarget({
          system: target.system,
          profile: controlProfile(account, target.system.key),
        });
      }
      setSelection(selected);
    };
    const changed = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(controlsPrefix(account))) refresh();
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [
    account,
    target,
  ]);

  const move = (input: MenuPadInput) => {
    if (topLayer()) return;
    const inside = pane.current?.contains(document.activeElement);
    const inList = list.current?.contains(document.activeElement);
    if (input === 'back') {
      if (editor.edit || inside || (opened && !inList)) return back();
      return leave();
    }
    if (!inside && !inList) {
      if (opened) focusPane();
      else focusList();
      return;
    }
    if (input === 'select') return selectMenuFocus(inside ? pane.current : list.current);
    if (input === 'up' || input === 'down') {
      const step = input === 'up' ? -1 : 1;
      if (inside && pane.current) stepControlRow(pane.current, step);
      else stepMenuFocus(list.current, step);
      return;
    }
    if (!inside) {
      if (input === 'right') selectMenuFocus(list.current);
      return;
    }
    if (!editor.edit && (input === 'earlier' || input === 'later')) {
      const next = (player + (input === 'earlier' ? -1 : 1) + 4) % 4;
      setPlayer(next);
      pane.current
        ?.querySelectorAll<HTMLButtonElement>('[data-actions="players"] button')
        [next]?.focus();
      return;
    }
    if (input === 'left' || input === 'right') {
      const group = document.activeElement?.closest('[data-actions]');
      const row = Array.from(group?.querySelectorAll('button') ?? []);
      const next =
        row[row.indexOf(document.activeElement as HTMLButtonElement) + (input === 'left' ? -1 : 1)];
      if (next) {
        next.focus();
        if (group?.getAttribute('data-actions') === 'players') next.click();
      } else if (input === 'left') back();
    }
  };
  useForegroundGamepad(
    !editor.listening && !editor.testing,
    move,
    editor.edit ? undefined : 'vertical',
  );
  const keydown = (event: KeyboardEvent) => {
    if (editor.listening) return editor.captureKey(event);
    if (event.repeat && (editor.edit || event.key === 'Escape')) {
      event.preventDefault();
      return;
    }
    const keys: Record<string, MenuPadInput> = {
      Escape: 'back',
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
      PageUp: 'earlier',
      PageDown: 'later',
    };
    if (keys[event.key]) {
      event.preventDefault();
      move(keys[event.key]);
    }
  };
  const choice = (item: Target) => {
    const game = item.profile.game;
    const current = item.system.key === target.system.key && game?.id === target.profile.game?.id;
    return (
      <button
        type="button"
        key={game?.id ?? item.system.key}
        aria-current={current}
        className={classes.choice}
        onClick={() => open(item)}
      >
        {game ? (
          <IconDeviceGamepad2
            size={20}
            aria-hidden="true"
          />
        ) : item.profile.shortcuts ? (
          <IconKeyboard
            size={20}
            aria-hidden="true"
          />
        ) : (
          <IconDeviceTv
            size={20}
            aria-hidden="true"
          />
        )}
        <span>
          {game ? (
            <>
              {game.name}
              <small className="romd-metadata">{item.system.name}</small>
            </>
          ) : (
            item.system.name
          )}
        </span>
        <IconChevronRight
          size={17}
          aria-hidden="true"
        />
      </button>
    );
  };
  return (
    <Stack
      className={classes.page}
      gap="lg"
    >
      <div>
        <Group
          justify="space-between"
          gap="xs"
        >
          <Title
            order={1}
            className="romd-page-heading"
          >
            Player controls
          </Title>
          {!editor.edit && (
            <Button
              variant="subtle"
              color="gray"
              leftSection={<IconArrowLeft size={16} />}
              rightSection={
                <Group
                  component="span"
                  gap={6}
                  aria-hidden="true"
                >
                  <FaceButtonGlyph lit="right" />
                  <kbd className={shell.key}>Esc</kbd>
                </Group>
              }
              onClick={() => move('back')}
              onKeyDown={keydown}
            >
              Back
            </Button>
          )}
        </Group>
        <Text
          className={classes.intro}
          c="dimmed"
        >
          System controls apply to every game except those you customize. Changes are saved for your
          account in this browser.
        </Text>
      </div>
      {targets.unavailable && (
        <Text
          c="dimmed"
          role="alert"
        >
          Couldn’t read all game controls from this browser.
        </Text>
      )}
      <fieldset
        className={classes.field}
        aria-label="Player controls"
        onKeyDown={keydown}
      >
        <div
          className={classes.layout}
          data-open={opened || undefined}
        >
          <div
            className={classes.list}
            ref={list}
            inert={!!editor.edit}
          >
            <h2 className="romd-eyebrow">All systems</h2>
            {choice({
              system: shortcutTarget,
              profile: controlProfile(account, shortcutTarget.key),
            })}
            <h2 className="romd-eyebrow">Systems</h2>
            {targets.systems.map(choice)}
            <h2 className="romd-eyebrow">Game overrides</h2>
            {targets.games.length ? (
              targets.games.map(choice)
            ) : (
              <Text
                size="sm"
                c="dimmed"
              >
                Choose “Customize this game” in the pause menu to give a game its own controls.
              </Text>
            )}
          </div>
          <section
            className={`${shell.menuPane} ${classes.pane}`}
            aria-label="Edit controls"
            ref={pane}
          >
            <div className={shell.paneHeader}>
              <button
                type="button"
                className={shell.paneBack}
                aria-label={editor.edit ? 'Back to controls' : 'Choose a system'}
                onClick={back}
              >
                <IconArrowLeft
                  size={22}
                  aria-hidden="true"
                />
              </button>
              <h2 className="romd-section-heading">
                {target.profile.game?.name ?? target.system.name}
              </h2>
              {!target.profile.shortcuts && <TestControllerButton editor={editor} />}
            </div>
            <PlayerControls
              key={target.profile.game?.id ?? target.system.key}
              standalone
              bindings={editorBindings(target.system.key, bindings, selection.issue, testShortcuts)}
              editor={editor}
              player={player}
              onPlayer={setPlayer}
              scope={{
                system: target.system.name,
                shortcuts: target.profile.shortcuts,
                game: target.profile.game?.name,
                override: selection.override,
                saved: selection.saved,
                onSwitch: target.profile.game
                  ? () => {
                      const result = inheritControls(target.profile);
                      if (result.issue) {
                        setSelection({
                          ...selection,
                          issue: result.issue,
                        });
                        return;
                      }
                      setTargets(listTargets(account));
                      setTarget({
                        system: target.system,
                        profile: controlProfile(account, target.system.key),
                      });
                      setSelection(result);
                      requestAnimationFrame(focusPane);
                    }
                  : undefined,
              }}
              onChange={(change) =>
                setSelection(editControls(target.profile, selection, bindings.layout, change))
              }
            />
          </section>
        </div>
      </fieldset>
    </Stack>
  );
}
