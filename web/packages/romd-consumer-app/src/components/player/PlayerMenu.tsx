import type { PlayerSaveSlot, PlayerSavesMessage, RewindMode } from '@romd/player-protocol';
import {
  IconArrowLeft,
  IconChevronRight,
  IconDeviceFloppy,
  IconDeviceGamepad2,
  IconKeyboard,
  IconMaximize,
  IconMinimize,
  IconPlayerPauseFilled,
  IconPlayerPlayFilled,
  IconPlayerTrackPrev,
  IconPlus,
  IconPower,
  IconSettings,
  IconVolume,
  IconVolumeOff,
} from '@tabler/icons-react';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import type { ControlChange, EditorBindings } from '../../controls/editor';
import type { PlayerSavesRequest, PlayerSavesResult } from '../../services/playerBridge';
import { TestControllerButton } from '../controls/ControllerTester';
import { DpadGlyph, FaceButtonGlyph, ShoulderGlyph } from './PadGlyphs';
import { type ControlScope, PlayerControls } from './PlayerControls';
import classes from './PlayerShell.module.css';
import { useBindingEditor } from './useBindingEditor';
import {
  menuControls,
  selectMenuFocus,
  stepControlRow,
  stepMenuFocus,
  useMenuGamepad,
} from './useMenuGamepad';
import type { StageFullscreen } from './useStageFullscreen';

export type PlayerMenuItem =
  | 'resume'
  | 'rewind'
  | 'controls'
  | 'shortcuts'
  | 'audio'
  | 'saves'
  | 'settings'
  | 'fullscreen'
  | 'quit';

/** The game's volume, from 0 to 1, and whether it is muted. */
export interface PlayerSound {
  volume: number;
  muted: boolean;
}

/** What the player holds for this game: its filled save state slots, and
 * whether the game itself has saved. */
export type PlayerSaves = Pick<PlayerSavesMessage, 'states' | 'gameSave'>;

const VOLUME_STEP = 0.1;

/** Unmuting a level of zero should restore audible sound. */
export function toggleMute(sound: PlayerSound): PlayerSound {
  return {
    volume: sound.volume || 0.5,
    muted: !sound.muted,
  };
}

// The slots a player can save to, in the order they are listed.
const SAVE_SLOTS = [
  'quick',
  '1',
  '2',
  '3',
  '4',
] as const satisfies readonly PlayerSaveSlot[];
const savedTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** Opens the browser's file picker. Browsers only do so on a click or a key
 * press, so a controller button gets no picker. */
function pickFile(onPicked: (file: File) => void) {
  const input = document.createElement('input');
  input.type = 'file';
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) onPicked(file);
  });
  input.click();
}

function downloadFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name.replace(/[\\/:*?"<>|]/g, '-');
  link.click();
  URL.revokeObjectURL(url);
}

function slotLabel(slot: PlayerSaveSlot): string {
  if (slot === 'quick') return 'Quick save';
  if (slot === 'resume') return 'Resume point';
  return slot === 'earlier' ? 'Earlier save state' : `Slot ${slot}`;
}

interface PlayerMenuProps {
  title: string;
  /** System and region, already joined. */
  detail: string;
  /** The game's cover art, shown in the space used for settings. */
  cover?: ReactNode;
  /** The item to focus when the menu opens, so returning from a panel or a
   * dialog lands where the player left. */
  initialItem: PlayerMenuItem;
  fullscreen: StageFullscreen;
  /** Null when the player can't report or change its sound. */
  sound: PlayerSound | null;
  onSoundChange: (sound: PlayerSound) => void;
  /** Null when the player can't keep save states. */
  saves: PlayerSaves | null;
  stateOnly?: boolean;
  /** Changes the saves and settles with the outcome. */
  onSavesRequest: (request: PlayerSavesRequest) => Promise<PlayerSavesResult>;
  /** Opens the rewind timeline. Absent when the player has no transport. */
  onRewind?: () => void;
  /** Why there is nothing to rewind to just now, shown in place of the action. */
  rewindUnavailable?: string;
  /** Absent when this game's recent play cannot be recorded. */
  rewindMode?: RewindMode;
  onRewindChange?: (mode: RewindMode) => void;
  onResume: () => void;
  scope?: ControlScope;
  bindings?: EditorBindings | null;
  onBindingChange?: (change: ControlChange) => void;
  shortcuts?: {
    bindings: EditorBindings;
    saved?: boolean;
    onChange: (change: ControlChange) => void;
  };
  /** The original panel is still available on older frames. */
  onControls: () => void;
  onQuit: () => void;
}

/** The frame that was on screen when a state was saved. */
function SlotThumbnail({ image }: { image?: Blob }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!image) return;
    const next = URL.createObjectURL(image);
    setUrl(next);
    return () => {
      URL.revokeObjectURL(next);
      setUrl(null);
    };
  }, [
    image,
  ]);
  return (
    <span
      className={classes.slotThumb}
      data-empty={!image || undefined}
    >
      {url && (
        <img
          src={url}
          alt=""
        />
      )}
    </span>
  );
}

// Back stays reachable but the first setting is the starting point.
function focusPane(pane: HTMLElement | null) {
  (
    pane?.querySelector<HTMLElement>('[data-actions="players"] [aria-pressed="true"]') ??
    pane?.querySelector<HTMLElement>('button:not([data-back]), input')
  )?.focus();
}

/** ROMD's pause menu, drawn over the game inside the stage so it shows in
 * fullscreen. A list runs down the left; an item with settings opens a pane
 * beside it, and Back steps out of the pane before it resumes the game. The
 * game is already paused when this mounts. */
export function PlayerMenu({
  title,
  detail,
  cover,
  initialItem,
  fullscreen,
  sound,
  onSoundChange,
  saves,
  stateOnly = false,
  onSavesRequest,
  onRewind,
  rewindUnavailable,
  rewindMode,
  onRewindChange,
  onResume,
  bindings,
  scope,
  onBindingChange,
  shortcuts,
  onControls,
  onQuit,
}: PlayerMenuProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const volumeRef = useRef<HTMLInputElement | null>(null);
  const listFocusRef = useRef<PlayerMenuItem>(initialItem);
  const volumeId = useId();
  type Pane = 'audio' | 'saves' | 'settings' | 'controls' | 'shortcuts';
  const [pane, setPane] = useState<Pane | null>(null);
  const [player, setPlayer] = useState(0);
  const editor = useBindingEditor(bindings?.players[player].slot ?? null);
  const integrated = !!bindings && !!onBindingChange;
  // The row whose actions are showing: a filled slot's Load, Overwrite and
  // Delete, or the question before the game save is replaced.
  const [openActions, setOpenActions] = useState<PlayerSaveSlot | 'insert' | 'restore' | null>(
    null,
  );
  const rowFocusRef = useRef<string | null>(null);
  const [insertFile, setInsertFile] = useState<File | null>(null);
  const [savesNote, setSavesNote] = useState<string | null>(null);
  const savesBusyRef = useRef(false);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [usingPad, setUsingPad] = useState(false);
  // The hints change on the volume bar, where left and right adjust it.
  const [onVolumeBar, setOnVolumeBar] = useState(false);
  const [fullscreenRefused, setFullscreenRefused] = useState(false);
  const recording = rewindMode && onRewindChange ? rewindMode : null;
  const openPane =
    pane === 'controls' && integrated
      ? 'controls'
      : pane === 'shortcuts' && shortcuts
        ? 'shortcuts'
        : pane === 'audio' && sound
          ? 'audio'
          : pane === 'saves' && saves
            ? 'saves'
            : pane === 'settings' && recording
              ? 'settings'
              : null;
  const mapping = openPane === 'controls' || openPane === 'shortcuts';
  const showPane = (id: Pane) => {
    editor.cancel();
    listFocusRef.current = id;
    setPane(id);
    // Already open: selecting it again still moves into the pane.
    if (openPane === id) focusPane(paneRef.current);
  };
  const closePane = () => {
    rowFocusRef.current = null;
    setOpenActions(null);
    setSavesNote(null);
    setPane(null);
  };

  const items: Array<{
    id: PlayerMenuItem;
    label: string;
    Icon: typeof IconPower;
    onSelect: () => void;
    /** What the item is set to, shown beside it. */
    value?: string;
    opensPane?: boolean;
    /** Kept in its place, with `value` saying why it does nothing. */
    unavailable?: boolean;
  }> = [
    {
      id: 'resume',
      label: 'Resume',
      Icon: IconPlayerPlayFilled,
      onSelect: onResume,
    },
    ...(onRewind
      ? [
          {
            id: 'rewind' as const,
            label: 'Rewind',
            Icon: IconPlayerTrackPrev,
            value: rewindUnavailable,
            unavailable: rewindUnavailable !== undefined,
            onSelect: () => {
              if (rewindUnavailable === undefined) onRewind();
            },
          },
        ]
      : []),
    {
      id: 'controls',
      label: 'Controls',
      Icon: IconDeviceGamepad2,
      onSelect: integrated ? () => showPane('controls') : onControls,
      opensPane: integrated,
    },
    ...(shortcuts?.bindings.players.some(({ groups }) => groups.length)
      ? [
          {
            id: 'shortcuts' as const,
            label: 'Player shortcuts',
            Icon: IconKeyboard,
            onSelect: () => showPane('shortcuts'),
            opensPane: true,
          },
        ]
      : []),
    ...(sound
      ? [
          {
            id: 'audio' as const,
            label: 'Audio',
            Icon: sound.muted ? IconVolumeOff : IconVolume,
            value: sound.muted ? 'Muted' : `${Math.round(sound.volume * 100)}%`,
            onSelect: () => showPane('audio'),
            opensPane: true,
          },
        ]
      : []),
    ...(saves
      ? [
          {
            id: 'saves' as const,
            label: 'Saves',
            Icon: IconDeviceFloppy,
            onSelect: () => showPane('saves'),
            opensPane: true,
          },
        ]
      : []),
    ...(recording
      ? [
          {
            id: 'settings' as const,
            label: 'Settings',
            Icon: IconSettings,
            onSelect: () => showPane('settings'),
            opensPane: true,
          },
        ]
      : []),
    ...(fullscreen.supported
      ? [
          {
            id: 'fullscreen' as const,
            label: fullscreen.active ? 'Exit full screen' : 'Full screen',
            Icon: fullscreen.active ? IconMinimize : IconMaximize,
            // Browsers refuse fullscreen asked for by a controller button.
            onSelect: () =>
              void fullscreen.toggle().then((changed) => setFullscreenRefused(!changed)),
          },
        ]
      : []),
    {
      id: 'quit',
      label: 'Quit game',
      Icon: IconPower,
      onSelect: onQuit,
    },
  ];

  // Focus follows the open pane: into it when it opens, back to its item when
  // it closes, and to the starting item when the menu itself opens.
  useEffect(() => {
    if (openPane) {
      focusPane(paneRef.current);
      return;
    }
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    );
    (buttons.find((button) => button.dataset.item === listFocusRef.current) ?? buttons[0])?.focus();
  }, [
    openPane,
  ]);
  // Inside Saves, focus follows a row's actions as they open and close.
  useEffect(() => {
    if (openPane !== 'saves') return;
    const target = openActions
      ? `[data-actions="${openActions}"] button`
      : rowFocusRef.current && `[data-row="${rowFocusRef.current}"]`;
    if (target) paneRef.current?.querySelector<HTMLElement>(target)?.focus();
  }, [
    openPane,
    openActions,
  ]);

  /** Sends one change, then closes the row's actions and says how it went. */
  const requestSaves = (
    request: PlayerSavesRequest,
    row: string,
    done: string | null,
    failed: string,
    onDone?: (result: PlayerSavesResult) => void,
  ) => {
    if (savesBusyRef.current) return;
    savesBusyRef.current = true;
    void onSavesRequest(request).then((result) => {
      savesBusyRef.current = false;
      if (!mountedRef.current) return;
      rowFocusRef.current = row;
      setOpenActions(null);
      // With no actions to close nothing re-renders, and not every browser
      // focuses a button it clicks.
      paneRef.current?.querySelector<HTMLElement>(`[data-row="${row}"]`)?.focus();
      setSavesNote(result.ok ? done : failed);
      if (result.ok) onDone?.(result);
    });
  };
  const saveState = (slot: PlayerSaveSlot) =>
    requestSaves(
      {
        action: 'save-state',
        slot,
      },
      slot,
      `Saved to ${slotLabel(slot)}.`,
      `Couldn't save to ${slotLabel(slot)}.`,
    );
  const selectSlot = (slot: PlayerSaveSlot, filled: boolean) => {
    setSavesNote(null);
    if (!filled) {
      saveState(slot);
      return;
    }
    rowFocusRef.current = slot;
    setOpenActions(openActions === slot ? null : slot);
  };
  const askBefore = (row: 'insert' | 'restore') => {
    setSavesNote(null);
    rowFocusRef.current = row;
    setOpenActions(row);
  };
  const replaceGameSave = (request: PlayerSavesRequest, row: string) =>
    requestSaves(request, row, null, "Couldn't replace the game save.", onResume);

  const setVolume = (volume: number) => {
    const next = Math.min(1, Math.max(0, Math.round(volume * 100) / 100));
    onSoundChange({
      volume: next,
      muted: next === 0,
    });
  };

  const focusGroup = () =>
    paneRef.current?.contains(document.activeElement) ? paneRef.current : listRef.current;
  const onVolume = () => document.activeElement === volumeRef.current;
  const back = () => {
    if (editor.edit) editor.cancel();
    else if (openActions) setOpenActions(null);
    else if (openPane) closePane();
    else onResume();
  };
  /** Actions sit in a row: Up leaves to what precedes it, Down to whatever
   * follows. Everywhere else focus steps through the group in order. */
  const stepVertical = (step: 1 | -1) => {
    const group = focusGroup();
    const actions = document.activeElement?.closest('[data-actions]');
    if (mapping && group && group === paneRef.current) {
      stepControlRow(group, step);
      return;
    }
    if (!group || !actions) {
      stepMenuFocus(group, step);
      return;
    }
    const all = menuControls(group);
    const inside = all.filter((element) => actions.contains(element));
    const edge = all.indexOf(inside[step === 1 ? inside.length - 1 : 0]);
    all[(edge + step + all.length) % all.length]?.focus();
  };
  /** Right opens the focused item's pane; Left leaves a pane, except on the
   * volume bar, where both adjust it. True when the press was used. */
  const stepAcross = (direction: 'left' | 'right') => {
    if (onVolume()) return false;
    const focused = document.activeElement;
    const actions = focused?.closest('[data-actions]');
    if (actions) {
      const buttons = Array.from(actions.querySelectorAll<HTMLElement>('button'));
      const target =
        buttons[buttons.indexOf(focused as HTMLElement) + (direction === 'right' ? 1 : -1)];
      if (target) {
        target.focus();
        if (actions.getAttribute('data-actions') === 'players') target.click();
      } else if (direction === 'left' && mapping) back();
      return true;
    }
    if (direction === 'left' && focusGroup() === paneRef.current) {
      if (editor.edit) editor.cancel();
      else closePane();
      return true;
    }
    if (
      direction === 'right' &&
      focused instanceof HTMLButtonElement &&
      focused.dataset.opensPane !== undefined
    ) {
      focused.click();
      return true;
    }
    return false;
  };

  const switchPlayer = (step: number) => {
    const tabs = paneRef.current?.querySelectorAll<HTMLButtonElement>(
      '[data-actions="players"] button',
    );
    if (!tabs?.length) return;
    const next = (player + step + tabs.length) % tabs.length;
    setPlayer(next);
    tabs[next].focus();
  };
  useMenuGamepad(
    !editor.listening && !editor.testing,
    (input) => {
      setUsingPad(true);
      if (input === 'up') stepVertical(-1);
      if (input === 'down') stepVertical(1);
      if (input === 'select') selectMenuFocus(focusGroup());
      if (input === 'left' || input === 'right') {
        if (onVolume() && sound)
          setVolume(sound.volume + (input === 'right' ? VOLUME_STEP : -VOLUME_STEP));
        else stepAcross(input);
      }
      if (input === 'back') back();
      if (input === 'start' && !editor.edit) onResume();
      if (mapping && !editor.edit && (input === 'earlier' || input === 'later'))
        switchPlayer(input === 'earlier' ? -1 : 1);
    },
    mapping && !editor.edit ? 'vertical' : undefined,
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    setUsingPad(false);
    if (editor.listening) {
      editor.captureKey(event);
      return;
    }
    if ((editor.edit || event.key === 'Escape') && event.repeat) {
      event.preventDefault();
      return;
    }
    if (mapping && !editor.edit && (event.key === 'PageUp' || event.key === 'PageDown')) {
      event.preventDefault();
      switchPlayer(event.key === 'PageUp' ? -1 : 1);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      back();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (stepAcross(event.key === 'ArrowLeft' ? 'left' : 'right')) event.preventDefault();
      return;
    }
    const step =
      event.key === 'ArrowDown' || (event.key === 'Tab' && !event.shiftKey)
        ? 1
        : event.key === 'ArrowUp' || event.key === 'Tab'
          ? -1
          : 0;
    if (step === 0) return;
    // Tab moves like the arrows, which also keeps focus inside the menu.
    event.preventDefault();
    if (event.key === 'Tab' && mapping) stepMenuFocus(focusGroup(), step);
    else stepVertical(step);
  };

  const horizontalActions = editor.edit && editor.edit.action !== 'assign';
  const keyHint = (label: string) => <kbd className={classes.key}>{label}</kbd>;
  // While muted the bar keeps the level an unmute will restore, drawn dim.
  const volumePercent = Math.round((sound?.volume ?? 0) * 100);

  const paneHeading = (name: string) => (
    <div className={classes.paneHeader}>
      <button
        type="button"
        data-back=""
        className={classes.paneBack}
        aria-label={editor.edit ? 'Back to Controls' : 'Back to pause menu'}
        onClick={editor.edit ? editor.cancel : closePane}
      >
        <IconArrowLeft
          size={22}
          aria-hidden="true"
        />
      </button>
      <h2 className={`romd-page-heading ${classes.paneHeading}`}>{name}</h2>
      {openPane === 'controls' && !!bindings?.targets.size && (
        <TestControllerButton editor={editor} />
      )}
    </div>
  );

  return (
    <div
      className={classes.menu}
      data-pane={mapping ? 'controls' : (openPane ?? undefined)}
      role="dialog"
      aria-modal="true"
      aria-label="Paused"
      onKeyDown={handleKeyDown}
    >
      <div
        ref={listRef}
        inert={!!editor.edit}
        className={classes.menuPanel}
      >
        <div className={classes.menuIdentity}>
          <span className={`romd-eyebrow ${classes.menuEyebrow}`}>
            <IconPlayerPauseFilled
              size={12}
              aria-hidden="true"
            />
            Paused
          </span>
          <span className={`romd-page-heading ${classes.menuTitle}`}>{title}</span>
          {detail && <span className="romd-metadata">{detail}</span>}
        </div>
        <div className={classes.menuList}>
          {items.map(({ id, label, Icon, onSelect, value, opensPane, unavailable }) => (
            <button
              key={id}
              type="button"
              className={classes.menuItem}
              data-item={id}
              data-opens-pane={opensPane || undefined}
              data-active={(opensPane && openPane === id) || undefined}
              aria-expanded={opensPane ? openPane === id : undefined}
              aria-disabled={unavailable || undefined}
              onClick={onSelect}
            >
              <Icon
                className={classes.menuItemIcon}
                size={24}
                aria-hidden="true"
              />
              <span className={classes.menuItemLabel}>{label}</span>
              {value && <span className={classes.menuItemValue}>{value}</span>}
              {opensPane && (
                <IconChevronRight
                  className={classes.menuItemChevron}
                  size={18}
                  aria-hidden="true"
                />
              )}
            </button>
          ))}
          {fullscreenRefused && (
            <output className={classes.menuNote}>
              Your browser needs a click or a key press to change full screen.
            </output>
          )}
        </div>
      </div>
      {!openPane && cover && (
        <div className={classes.menuCover}>
          {cover}
          <div className={classes.controllerHint}>
            <IconDeviceGamepad2
              size={20}
              aria-hidden="true"
            />
            <span>
              Hold <kbd className={classes.key}>Select</kbd> in game for shortcuts
            </span>
          </div>
        </div>
      )}
      <div
        className={classes.menuHints}
        data-input={usingPad ? 'pad' : 'keys'}
        aria-hidden="true"
      >
        {editor.testing ? (
          <span>{keyHint('Esc')} End test</span>
        ) : editor.listening ? (
          <span>{usingPad ? <FaceButtonGlyph lit="right" /> : keyHint('Esc')} Cancel</span>
        ) : (
          <>
            <span>
              {usingPad ? (
                <DpadGlyph lit={horizontalActions ? 'horizontal' : 'vertical'} />
              ) : (
                keyHint(horizontalActions ? '←→' : '↑↓')
              )}
              Move
            </span>
            {onVolumeBar ? (
              <span>
                {usingPad ? <DpadGlyph lit="horizontal" /> : keyHint('←→')}
                Adjust
              </span>
            ) : (
              <span>
                {usingPad ? <FaceButtonGlyph lit="bottom" /> : keyHint('Enter')}
                Select
              </span>
            )}
            <span>
              {usingPad ? <FaceButtonGlyph lit="right" /> : keyHint('Esc')}
              {openPane ? 'Back' : 'Resume'}
            </span>
            {mapping && !editor.edit && (
              <span>
                {usingPad ? (
                  <>
                    <ShoulderGlyph side="left" />
                    <ShoulderGlyph side="right" />
                  </>
                ) : (
                  keyHint('PgUp / PgDn')
                )}
                Player
              </span>
            )}
          </>
        )}
      </div>
      {openPane === 'controls' && bindings && onBindingChange && (
        <section
          ref={paneRef}
          className={classes.menuPane}
          aria-label="Controls"
        >
          {paneHeading('Controls')}
          <PlayerControls
            scope={scope}
            bindings={bindings}
            player={player}
            onPlayer={setPlayer}
            editor={editor}
            onChange={onBindingChange}
          />
        </section>
      )}
      {openPane === 'shortcuts' && shortcuts && (
        <section
          ref={paneRef}
          className={classes.menuPane}
          aria-label="Player shortcuts"
        >
          {paneHeading('Player shortcuts')}
          <PlayerControls
            bindings={shortcuts.bindings}
            scope={{
              shortcuts: true,
              system: 'Player shortcuts',
              override: false,
              saved: shortcuts.saved,
            }}
            editor={editor}
            player={player}
            onPlayer={setPlayer}
            onChange={shortcuts.onChange}
          />
        </section>
      )}
      {openPane === 'audio' && sound && (
        <section
          ref={paneRef}
          className={classes.menuPane}
          aria-label="Audio"
        >
          {paneHeading('Audio')}
          <p className={classes.paneIntro}>Applies to every game you play in this browser.</p>
          <div className={classes.setting}>
            <div className={classes.settingHead}>
              <label htmlFor={volumeId}>Volume</label>
              <span className={classes.settingValue}>
                {sound.muted ? 'Muted' : `${volumePercent}%`}
              </span>
            </div>
            <input
              ref={volumeRef}
              id={volumeId}
              type="range"
              className={classes.volume}
              data-muted={sound.muted || undefined}
              style={
                {
                  '--fill': `${volumePercent}%`,
                } as CSSProperties
              }
              min={0}
              max={100}
              step={5}
              value={volumePercent}
              onChange={(event) => setVolume(Number(event.currentTarget.value) / 100)}
              onFocus={() => setOnVolumeBar(true)}
              onBlur={() => setOnVolumeBar(false)}
            />
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={sound.muted}
            aria-label="Mute"
            className={classes.setting}
            onClick={() => onSoundChange(toggleMute(sound))}
          >
            <span className={classes.settingHead}>
              <span>Mute</span>
              <span className={classes.switch} />
            </span>
          </button>
        </section>
      )}
      {openPane === 'settings' && recording && onRewindChange && (
        <section
          ref={paneRef}
          className={classes.menuPane}
          aria-label="Settings"
        >
          {paneHeading('Settings')}
          <p className={classes.paneIntro}>Applies to every game you play in this browser.</p>
          <button
            type="button"
            role="switch"
            aria-checked={recording === 'auto'}
            aria-label="Rewind recording"
            className={classes.setting}
            onClick={() => onRewindChange(recording === 'auto' ? 'off' : 'auto')}
          >
            <span className={classes.settingHead}>
              <span>Rewind recording</span>
              <span className={classes.switch} />
            </span>
            <span className={classes.settingNote}>
              Keeps the last 30 seconds of play so you can step back to an earlier moment.
            </span>
          </button>
        </section>
      )}
      {openPane === 'saves' && saves && (
        <section
          ref={paneRef}
          className={classes.menuPane}
          aria-label="Saves"
        >
          {paneHeading('Saves')}
          <div className={classes.savesList}>
            <h3 className={`romd-eyebrow ${classes.paneSection}`}>Save states</h3>
            <p className={classes.paneIntro}>
              Pick an empty slot to save in this browser. Choose a snapshot to load or download it.
            </p>
            {[
              ...(saves.states.some((state) => state.slot === 'resume')
                ? [
                    'resume' as const,
                  ]
                : []),
              ...SAVE_SLOTS,
              ...(saves.states.some((state) => state.slot === 'earlier')
                ? [
                    'earlier' as const,
                  ]
                : []),
            ].map((slot) => {
              const state = saves.states.find((candidate) => candidate.slot === slot);
              const label = slotLabel(slot);
              return (
                <div
                  key={slot}
                  className={classes.slot}
                >
                  <button
                    type="button"
                    className={`${classes.setting} ${classes.slotRow}`}
                    data-row={slot}
                    aria-expanded={state ? openActions === slot : undefined}
                    onClick={() => selectSlot(slot, state !== undefined)}
                  >
                    <SlotThumbnail image={state?.thumbnail} />
                    <span className={classes.slotText}>
                      <span>{label}</span>
                      <span className={classes.slotTime}>
                        {!state
                          ? 'Empty'
                          : state.savedAt === null
                            ? 'Saved with the old toolbar'
                            : savedTime.format(state.savedAt)}
                      </span>
                    </span>
                    {state ? (
                      <IconChevronRight
                        size={18}
                        aria-hidden="true"
                      />
                    ) : (
                      <IconPlus
                        size={18}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                  {state && openActions === slot && (
                    // biome-ignore lint/a11y/useSemanticElements: a fieldset would restyle the row
                    <div
                      className={`${classes.slotActions} ${classes.slotActionsInset}`}
                      data-actions={slot}
                      role="group"
                      aria-label={`${label} actions`}
                    >
                      <button
                        type="button"
                        className={classes.slotAction}
                        onClick={() =>
                          requestSaves(
                            {
                              action: 'load-state',
                              slot,
                            },
                            slot,
                            null,
                            `Couldn't load ${label}.`,
                            onResume,
                          )
                        }
                      >
                        Load
                      </button>
                      {slot !== 'earlier' && (
                        <button
                          type="button"
                          className={classes.slotAction}
                          onClick={() => saveState(slot)}
                        >
                          Overwrite
                        </button>
                      )}
                      <button
                        type="button"
                        className={classes.slotAction}
                        onClick={() =>
                          requestSaves(
                            {
                              action: 'export-state',
                              slot,
                            },
                            slot,
                            null,
                            `Couldn't download ${label}.`,
                            ({ file }) => file && downloadFile(file, `${title} - ${label}.state`),
                          )
                        }
                      >
                        Download
                      </button>
                      {slot !== 'earlier' && (
                        <button
                          type="button"
                          className={classes.slotAction}
                          onClick={() =>
                            requestSaves(
                              {
                                action: 'delete-state',
                                slot,
                              },
                              slot,
                              `Deleted ${label}.`,
                              `Couldn't delete ${label}.`,
                            )
                          }
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <div className={classes.slotActions}>
              <button
                type="button"
                className={classes.slotAction}
                data-row="import"
                onClick={() =>
                  pickFile((file) =>
                    requestSaves(
                      {
                        action: 'import-state',
                        file,
                      },
                      'import',
                      null,
                      "That file isn't a save state for this game.",
                      onResume,
                    ),
                  )
                }
              >
                Load from file
              </button>
            </div>
            <p className={classes.paneIntro}>
              In game, hold Select and press the right shoulder to quick save or the left shoulder
              to quick load.
            </p>
            {stateOnly ? (
              <p className={classes.paneIntro}>
                Use save states or Save &amp; quit to keep your progress. This player does not store
                memory cards.
              </p>
            ) : (
              <>
                <h3 className={`romd-eyebrow ${classes.paneSection}`}>Game save</h3>
                <p className={classes.paneIntro}>
                  The game saves this file automatically. It works in other emulators.{' '}
                  {saves.gameSave.exists ? '' : "This game hasn't saved yet."}
                </p>
                {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would restyle the row */}
                <div
                  className={classes.slotActions}
                  data-actions="game-save"
                  role="group"
                  aria-label="Game save actions"
                >
                  {saves.gameSave.exists && (
                    <button
                      type="button"
                      className={classes.slotAction}
                      data-row="export-game-save"
                      onClick={() =>
                        requestSaves(
                          {
                            action: 'export-game-save',
                          },
                          'export-game-save',
                          null,
                          "Couldn't download the game save.",
                          ({ file, fileName }) =>
                            file &&
                            downloadFile(file, `${title}.${fileName?.split('.').pop() ?? 'srm'}`),
                        )
                      }
                    >
                      Download
                    </button>
                  )}
                  <button
                    type="button"
                    className={classes.slotAction}
                    data-row="insert"
                    onClick={() =>
                      pickFile((file) => {
                        setInsertFile(file);
                        askBefore('insert');
                      })
                    }
                  >
                    Insert save file
                  </button>
                  {saves.gameSave.backupSavedAt !== null && (
                    <button
                      type="button"
                      className={classes.slotAction}
                      data-row="restore"
                      onClick={() => askBefore('restore')}
                    >
                      Restore previous
                    </button>
                  )}
                </div>
                {(openActions === 'insert' || openActions === 'restore') && (
                  // biome-ignore lint/a11y/useSemanticElements: a fieldset would restyle the row
                  <div
                    className={classes.slotConfirm}
                    data-actions={openActions}
                    role="group"
                    aria-label="Replace the game save"
                  >
                    <p className={classes.slotConfirmText}>
                      {openActions === 'insert'
                        ? `Replace the game save with ${insertFile?.name ?? 'this file'}?`
                        : `Put back the game save from ${savedTime.format(saves.gameSave.backupSavedAt ?? 0)}?`}{' '}
                      The game restarts, and the save it has now is kept as the previous one.
                    </p>
                    <button
                      type="button"
                      className={classes.slotAction}
                      onClick={() =>
                        openActions === 'insert' && insertFile
                          ? replaceGameSave(
                              {
                                action: 'insert-game-save',
                                file: insertFile,
                              },
                              'insert',
                            )
                          : replaceGameSave(
                              {
                                action: 'restore-game-save',
                              },
                              'restore',
                            )
                      }
                    >
                      Replace and restart
                    </button>
                    <button
                      type="button"
                      className={classes.slotAction}
                      onClick={() => setOpenActions(null)}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
          {savesNote && <output className={classes.menuNote}>{savesNote}</output>}
        </section>
      )}
    </div>
  );
}
