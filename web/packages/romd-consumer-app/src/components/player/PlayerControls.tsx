import { type BindingRow, PLAYER_PAD_SHORTCUTS } from '@romd/player-protocol';
import {
  IconArrowRight,
  IconArrowsExchange,
  IconBackspace,
  IconDeviceGamepad,
  IconDeviceGamepad2,
  IconDeviceTv,
  IconKeyboard,
  IconRestore,
  IconTrash,
} from '@tabler/icons-react';
import { type PointerEvent, useEffect, useRef, useState } from 'react';
import type { ControlChange, EditorBindings } from '../../controls/editor';
import { oppositeStickId } from '../../controls/emulatorjs/actions';
import { activePad, readGamepads } from '../../controls/gamepads';
import { ControllerDiagram } from '../controls/ControllerDiagram';
import { ControllerTester } from '../controls/ControllerTester';
import { PadLabel } from '../controls/PadLabel';
import { FaceButtonGlyph } from './PadGlyphs';
import classes from './PlayerShell.module.css';
import type { BindingEdit, useBindingEditor } from './useBindingEditor';

function keyLabel(key: string) {
  return key.replace(' arrow', '').replace('Arrow', '').toUpperCase();
}

export interface ControlScope {
  system: string;
  shortcuts?: boolean;
  game?: string;
  override: boolean;
  saved?: boolean;
  onSwitch?: () => void;
}

interface Props {
  scope?: ControlScope;
  standalone?: boolean;
  bindings: EditorBindings;
  player: number;
  onPlayer: (index: number) => void;
  editor: ReturnType<typeof useBindingEditor>;
  onChange: (change: ControlChange) => void;
}

export function PlayerControls({
  standalone = false,
  bindings,
  player,
  onPlayer,
  editor,
  onChange,
  scope,
}: Props) {
  const { players, pads, touch, system, targets } = bindings;
  const [focused, setFocused] = useState<BindingRow | null>(null);
  const [hovered, setHovered] = useState<BindingRow | null>(null);
  const { slot, groups } = players[player];
  const controller = activePad(readGamepads() ?? [], standalone ? 'any' : slot);
  const standard = !controller || controller.mapping === 'standard';
  const { edit, begin, cancel } = editor;
  const preview = edit ? ('row' in edit ? edit.row : null) : (hovered ?? focused);
  const target = preview ? targets.get(preview.id) : undefined;
  const previewRow = (row: BindingRow) => ({
    onFocus: () => {
      setHovered(null);
      setFocused(row);
    },
    onBlur: () => setFocused(null),
    onPointerMove: (event: PointerEvent) => {
      if (event.pointerType === 'mouse') setHovered(row);
    },
    onPointerLeave: () => setHovered(null),
  });
  return (
    <div
      className={classes.controlsBody}
      data-editing={!!edit || undefined}
    >
      {!edit && scope?.shortcuts && <ShortcutGuide />}
      {!scope?.shortcuts && (!edit || target) && (
        <ControllerDiagram
          system={system}
          label={scope?.system ?? system.toUpperCase()}
          name={preview?.name}
          target={target}
          editing={!!edit}
        />
      )}
      {edit?.action === 'test' ? (
        <ControllerTester
          bindings={bindings}
          player={player}
          standalone={standalone}
          label={scope?.system ?? system.toUpperCase()}
          onDone={cancel}
        />
      ) : edit?.action === 'assign' ? (
        <ControllerPicker
          bindings={bindings}
          player={player}
          onPick={(slot) => {
            onChange({
              action: 'assign',
              player,
              slot,
            });
            cancel();
          }}
        />
      ) : edit?.action === 'scope' && scope ? (
        <ScopeConfirmation
          scope={scope}
          onCancel={cancel}
        />
      ) : (
        edit &&
        edit.action !== 'scope' && (
          <BindingEditor
            scope={scope}
            edit={edit}
            player={player}
            standard={standard}
            opposite={
              edit.action === 'map' && scope && targets.get(edit.row.id)?.startsWith('stick')
                ? groups
                    .flatMap((group) => group.rows)
                    .find((row) => row.id === oppositeStickId(edit.row.id))
                : undefined
            }
            slot={standalone ? 'any' : slot}
            onCancel={cancel}
            onChange={(change) => {
              onChange(change);
              cancel();
            }}
          />
        )
      )}
      <div
        hidden={!!edit}
        className={classes.bindingList}
      >
        {scope && (
          <div
            className={classes.scope}
            data-override={scope.override || undefined}
          >
            {scope.shortcuts ? (
              <IconKeyboard
                size={23}
                aria-hidden="true"
              />
            ) : scope.override ? (
              <IconDeviceGamepad
                size={23}
                aria-hidden="true"
              />
            ) : (
              <IconDeviceTv
                size={23}
                aria-hidden="true"
              />
            )}
            <div>
              <strong>
                {scope.shortcuts
                  ? 'All systems and games'
                  : scope.override
                    ? 'This game only'
                    : `All ${scope.system} games`}
              </strong>
              <output>
                {scope.saved && !bindings.issue
                  ? 'Saved locally'
                  : scope.override
                    ? scope.game
                    : 'This browser'}
              </output>
            </div>
            {scope.onSwitch && (
              <button
                type="button"
                className={classes.slotAction}
                onClick={(event) =>
                  begin(event.currentTarget, {
                    action: 'scope',
                  })
                }
              >
                {scope.override ? 'Use system controls' : 'Customize this game'}
              </button>
            )}
          </div>
        )}
        <div
          className={classes.players}
          data-actions="players"
        >
          {[
            0,
            1,
            2,
            3,
          ].map((index) => (
            <button
              type="button"
              className={classes.slotAction}
              aria-pressed={player === index}
              key={index}
              onClick={() => onPlayer(index)}
            >
              Player {index + 1}
            </button>
          ))}
        </div>
        {bindings.issue && (
          <output className={classes.menuNote}>
            {bindings.issue === 'key'
              ? 'This key isn’t supported. Choose a different key.'
              : 'Browser storage unavailable. Changes won’t be saved.'}
          </output>
        )}
        {standalone || scope?.shortcuts ? null : pads.length ? (
          <button
            type="button"
            className={`${classes.setting} ${classes.device}`}
            onClick={(event) =>
              begin(event.currentTarget, {
                action: 'assign',
              })
            }
          >
            <IconDeviceGamepad2
              size={22}
              aria-hidden="true"
            />
            {slot === null ? 'Assign controller' : `Controller ${slot + 1}`}
            <IconArrowsExchange
              size={20}
              aria-hidden="true"
            />
          </button>
        ) : (
          <span className={classes.noPad}>
            <IconKeyboard
              size={20}
              aria-hidden="true"
            />{' '}
            Keyboard only · No controller connected
          </span>
        )}
        {!scope?.shortcuts && touch !== null && player === 0 && (
          <button
            type="button"
            role="switch"
            aria-checked={touch}
            className={`${classes.setting} ${classes.device}`}
            onClick={() =>
              onChange({
                action: 'touch',
              })
            }
          >
            On-screen controls <span className={classes.switch} />
          </button>
        )}
        <div
          className={`${classes.bindingGrid} ${classes.bindingHead} romd-metadata`}
          aria-hidden="true"
        >
          <span>Action</span>
          <span>
            <IconDeviceGamepad2 size={17} />
            <span className={classes.controllerLabel}>Controller</span>
            <span className={classes.padShort}>Pad</span>
          </span>
          <span>
            <IconKeyboard size={17} />
            Key
          </span>
        </div>
        <div
          className={classes.savesList}
          key={player}
        >
          {scope?.shortcuts && (
            <p className={classes.settingNote}>
              Emulator quick saves last until you close the game. Use Saves in the pause menu to
              keep a state.
            </p>
          )}
          {groups.map((group) => (
            <div
              className={classes.bindingGroup}
              key={group.label}
            >
              {!scope?.shortcuts && (
                <h3 className={`${classes.groupLabel} romd-eyebrow`}>{group.label}</h3>
              )}
              {group.rows.map((row) => (
                <div
                  key={row.id}
                  className={classes.bindingLine}
                  data-actions="mapping"
                >
                  <button
                    type="button"
                    {...previewRow(row)}
                    className={`${classes.setting} ${classes.bindingGrid}`}
                    onClick={(event) =>
                      begin(event.currentTarget, {
                        action: 'map',
                        row,
                      })
                    }
                  >
                    <span>{row.name}</span>{' '}
                    <span className={classes.padLabel}>
                      <PadLabel
                        input={row.pad}
                        standard={standard}
                      />
                    </span>{' '}
                    <span>
                      {row.key ? <kbd className={classes.key}>{keyLabel(row.key)}</kbd> : '—'}
                    </span>
                  </button>
                  <button
                    type="button"
                    {...previewRow(row)}
                    className={classes.unmap}
                    aria-label={`Clear ${row.name}`}
                    onClick={(event) =>
                      begin(event.currentTarget, {
                        action: 'unmap',
                        row,
                      })
                    }
                  >
                    <IconBackspace
                      size={19}
                      aria-hidden="true"
                    />
                  </button>
                </div>
              ))}
            </div>
          ))}
          <div
            className={classes.slotActions}
            data-actions="defaults"
          >
            <button
              type="button"
              className={classes.slotAction}
              onClick={(e) =>
                begin(e.currentTarget, {
                  action: 'reset',
                })
              }
            >
              <IconRestore
                size={18}
                aria-hidden="true"
              />{' '}
              Restore defaults
            </button>
            <button
              type="button"
              className={classes.slotAction}
              onClick={(e) =>
                begin(e.currentTarget, {
                  action: 'clear',
                })
              }
            >
              <IconTrash
                size={18}
                aria-hidden="true"
              />{' '}
              Clear all
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ShortcutGuide() {
  return (
    <aside className={classes.shortcutGuide}>
      <h3 className="romd-section-heading">Built-in shortcuts</h3>
      <p className={classes.settingNote}>
        Hold <kbd className={classes.key}>Select</kbd> during play to see the combinations available
        for your game.
      </p>
      <dl>
        {PLAYER_PAD_SHORTCUTS.map(({ event, label, control }) => (
          <div key={event}>
            <dt>{label}</dt>
            <dd className="romd-metadata">Select + {control}</dd>
          </div>
        ))}
      </dl>
      <p className={classes.settingNote}>
        These combinations stay fixed. The editable keys and buttons trigger emulator actions
        separately.
      </p>
    </aside>
  );
}

function ControllerPicker({
  bindings,
  player,
  onPick,
}: {
  bindings: EditorBindings;
  player: number;
  onPick: (slot: number | null) => void;
}) {
  const selected = useRef<HTMLButtonElement>(null);
  const slot = bindings.players[player].slot;
  useEffect(() => {
    if (selected.current && (slot === null || bindings.pads.includes(slot)))
      selected.current.focus();
  }, [
    slot,
    bindings.pads,
  ]);
  return (
    <>
      <h3 className="romd-section-heading">Controller for Player {player + 1}</h3>
      {[
        ...bindings.pads,
        null,
      ].map((index) => {
        const owner = bindings.players.findIndex((other) => other.slot === index);
        const current = slot === index;
        return (
          <button
            type="button"
            className={`${classes.setting} ${classes.device}`}
            key={index ?? 'none'}
            ref={current ? selected : undefined}
            aria-pressed={current}
            onClick={() => onPick(index)}
          >
            {index === null ? 'Keyboard only' : `Controller ${index + 1}`}{' '}
            <span className={classes.settingValue}>
              {current
                ? 'Current'
                : index !== null && owner !== -1
                  ? `Move from Player ${owner + 1}`
                  : ''}
            </span>
          </button>
        );
      })}
    </>
  );
}

function ScopeConfirmation({ scope, onCancel }: { scope: ControlScope; onCancel: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, []);
  return (
    <div className={`${classes.setting} ${classes.bindingEditor}`}>
      <span className="romd-eyebrow">{scope.game}</span>
      <h3 className="romd-section-heading">
        {scope.override ? 'Use system controls?' : 'Customize this game?'}
      </h3>
      <span className={classes.settingNote}>
        {scope.override
          ? `Remove this game’s custom controls for all four players. It will use your current and future ${scope.system} controls.`
          : `Start with a copy of your ${scope.system} controls. Changes will apply only to this game, and future system changes won’t affect it.`}
      </span>
      <div
        className={classes.slotActions}
        data-actions="scope"
      >
        <button
          className={classes.slotAction}
          type="button"
          ref={cancel}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          className={classes.slotAction}
          type="button"
          onClick={() => {
            scope.onSwitch?.();
            onCancel();
          }}
        >
          {scope.override ? 'Use system controls' : 'Create game controls'}
        </button>
      </div>
    </div>
  );
}

function BindingEditor({
  scope,
  edit,
  player,
  slot,
  standard,
  opposite,
  onChange,
  onCancel,
}: {
  scope?: ControlScope;
  edit: Exclude<
    BindingEdit,
    {
      action: 'assign' | 'scope' | 'test';
    }
  >;
  player: number;
  slot: number | null | 'any';
  standard: boolean;
  opposite?: BindingRow;
  onChange: (change: ControlChange) => void;
  onCancel: () => void;
}) {
  const actions = useRef<HTMLDivElement>(null);
  const candidate = edit.action === 'map' ? edit.candidate : undefined;
  const listening = edit.action === 'map' && !candidate;
  const [paired, setPaired] = useState(true);
  const axis = opposite && candidate?.input.kind === 'axis' ? candidate.input : null;
  const row = 'row' in edit ? edit.row : null;
  const name = row ? row.name : '';
  const title =
    edit.action === 'map'
      ? `Map ${name}`
      : edit.action === 'unmap'
        ? `Clear ${name}?`
        : edit.action === 'reset'
          ? 'Restore defaults?'
          : 'Clear all bindings?';
  useEffect(() => {
    actions.current
      ?.querySelector<HTMLButtonElement>(candidate ? '[data-apply]' : 'button')
      ?.focus();
  }, [
    candidate,
  ]);
  const confirm = () => {
    if (edit.action === 'map' && !candidate) return;
    if (paired && axis && row)
      return onChange({
        action: 'axis',
        id: row.id,
        player,
        input: axis,
      });
    if ('row' in edit)
      onChange({
        action: 'map',
        player,
        id: edit.row.id,
        input: candidate?.input ?? null,
      });
    else onChange(edit);
  };
  const apply = (
    <button
      data-apply=""
      type="button"
      className={classes.slotAction}
      onClick={confirm}
    >
      {candidate
        ? scope
          ? scope.shortcuts
            ? 'Save for all games'
            : scope.override
              ? 'Save for this game'
              : `Save for ${scope.system}`
          : 'Apply'
        : edit.action === 'reset'
          ? 'Restore'
          : 'Clear'}
    </button>
  );
  return (
    <div className={`${classes.setting} ${classes.bindingEditor}`}>
      <span className="romd-eyebrow">
        {scope &&
          (scope.shortcuts
            ? 'All systems · '
            : scope.override
              ? 'This game only · '
              : `All ${scope.system} games · `)}
        {row ? `Player ${player + 1}` : 'All players'}
      </span>
      <h3 className="romd-section-heading">{title}</h3>
      {scope && (
        <span className={classes.settingNote}>
          {scope.shortcuts
            ? 'Saves this shortcut set for all games in this browser, replacing any older game shortcuts.'
            : scope.override
              ? `Only ${scope.game} will change.`
              : `Applies to ${scope.system} games unless they have custom controls.`}
        </span>
      )}
      <div aria-live="polite">
        {candidate && row ? (
          <div className={classes.preview}>
            {candidate.input.kind === 'key' ? (
              keyLabel(row.key) || '—'
            ) : (
              <PadLabel
                input={row.pad}
                standard={standard}
              />
            )}
            <IconArrowRight
              size={20}
              aria-label="to"
            />
            <strong>
              {candidate.input.kind === 'key' ? (
                keyLabel(candidate.label ?? '')
              ) : (
                <PadLabel
                  input={candidate.input}
                  standard={standard}
                />
              )}
            </strong>
          </div>
        ) : listening ? (
          <>
            <div
              className={classes.preview}
              data-listening=""
            >
              <IconDeviceGamepad2 aria-hidden="true" />
              {slot === null ? 'Press a key' : 'Press a button, move a stick or press a key'}
            </div>
            {slot !== null && standard && (
              <div className={classes.settingNote}>
                Tap <FaceButtonGlyph lit="right" /> to cancel. Hold it to bind.
              </div>
            )}
          </>
        ) : (
          <span className={classes.settingNote}>
            {row
              ? 'Removes both the key and the controller input for this action.'
              : edit.action === 'clear'
                ? scope?.shortcuts
                  ? 'Removes the shortcut keys and buttons for all four players. Game controls stay the same.'
                  : 'Removes the game controls for all four players. Player shortcuts stay the same.'
                : scope?.shortcuts
                  ? 'Restores the original shortcuts for all four players. Game controls stay the same.'
                  : 'Restores the original game controls for all four players. Player shortcuts stay the same.'}
          </span>
        )}
      </div>
      {axis && opposite && (
        <button
          type="button"
          className={`${classes.setting} ${classes.device}`}
          role="switch"
          aria-checked={paired}
          onClick={() => setPaired(!paired)}
        >
          Also map {opposite.name.toLowerCase()} to{' '}
          <PadLabel
            standard={standard}
            input={{
              ...axis,
              direction: axis.direction === 1 ? -1 : 1,
            }}
          />
          <span className={classes.switch} />
        </button>
      )}
      <div
        className={classes.slotActions}
        data-actions="binding-confirm"
        ref={actions}
      >
        {candidate && apply}
        <button
          type="button"
          className={classes.slotAction}
          onClick={onCancel}
        >
          Cancel
        </button>
        {!candidate && !listening && apply}
      </div>
    </div>
  );
}
