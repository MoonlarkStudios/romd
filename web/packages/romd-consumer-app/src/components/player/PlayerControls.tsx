import type { BindingChange, PadBinding, PlayerBindingsMessage } from '@romd/player-protocol';
import {
  IconArrowRight,
  IconArrowsExchange,
  IconBackspace,
  IconDeviceGamepad2,
  IconKeyboard,
  IconRestore,
  IconTrash,
} from '@tabler/icons-react';
import { useEffect, useRef } from 'react';
import { FaceButtonGlyph } from './PadGlyphs';
import classes from './PlayerShell.module.css';
import type { BindingEdit, useBindingEditor } from './useBindingEditor';

const faces = [
  'bottom',
  'right',
  'left',
  'top',
] as const;
const buttons = [
  'Bottom',
  'Right',
  'Left',
  'Top',
  'L1',
  'R1',
  'L2',
  'R2',
  'Select',
  'Start',
  'L3',
  'R3',
  'D-pad ↑',
  'D-pad ↓',
  'D-pad ←',
  'D-pad →',
  'Home',
];

function PadLabel({ input, standard }: { input: PadBinding | null; standard: boolean }) {
  if (!input) return '—';
  const { index } = input;
  if (input.kind === 'axis') {
    if (index > 3 || !standard) return `Axis ${index + 1} ${input.direction > 0 ? '+' : '−'}`;
    const arrow = index % 2 ? (input.direction > 0 ? '↓' : '↑') : input.direction > 0 ? '→' : '←';
    return `${index < 2 ? 'L' : 'R'} stick ${arrow}`;
  }
  if (!standard || !buttons[index]) return `Button ${index + 1}`;
  return (
    <>
      {faces[index] && <FaceButtonGlyph lit={faces[index]} />} {buttons[index]}
    </>
  );
}

function keyLabel(key: string) {
  return key.replace(' arrow', '').replace('Arrow', '').toUpperCase();
}

function actionName(name: string) {
  return name.toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

interface Props {
  bindings: PlayerBindingsMessage;
  player: number;
  onPlayer: (index: number) => void;
  editor: ReturnType<typeof useBindingEditor>;
  onChange: (change: BindingChange) => void;
}

export function PlayerControls({ bindings, player, onPlayer, editor, onChange }: Props) {
  const { players, pads, touch } = bindings;
  const { slot, rows } = players[player];
  const standard = slot === null || navigator.getGamepads?.()[slot]?.mapping === 'standard';
  const { edit, begin, cancel } = editor;
  return (
    <>
      {edit?.action === 'assign' ? (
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
      ) : (
        edit && (
          <BindingEditor
            edit={edit}
            player={player}
            standard={standard}
            slot={slot}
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
              : 'Couldn’t save these controls. They’ll work until you leave the game.'}
          </output>
        )}
        {pads.length ? (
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
            Keyboard only · Connect a controller to play
          </span>
        )}
        {touch !== null && player === 0 && (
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
          {rows.map((row) => (
            <div
              key={row.id}
              className={classes.bindingLine}
              data-actions="mapping"
            >
              <button
                type="button"
                className={`${classes.setting} ${classes.bindingGrid}`}
                onClick={(event) =>
                  begin(event.currentTarget, {
                    action: 'map',
                    row,
                  })
                }
              >
                <span>{actionName(row.name)}</span>{' '}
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
                className={classes.unmap}
                aria-label={`Clear ${actionName(row.name)}`}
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
    </>
  );
}

function ControllerPicker({
  bindings,
  player,
  onPick,
}: {
  bindings: PlayerBindingsMessage;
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

function BindingEditor({
  edit,
  player,
  slot,
  standard,
  onChange,
  onCancel,
}: {
  edit: Exclude<
    BindingEdit,
    {
      action: 'assign';
    }
  >;
  player: number;
  slot: number | null;
  standard: boolean;
  onChange: (change: BindingChange) => void;
  onCancel: () => void;
}) {
  const actions = useRef<HTMLDivElement>(null);
  const candidate = edit.action === 'map' ? edit.candidate : undefined;
  const listening = edit.action === 'map' && !candidate;
  const row = 'row' in edit ? edit.row : null;
  const name = row ? actionName(row.name) : '';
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
      {candidate ? 'Apply' : edit.action === 'reset' ? 'Restore' : 'Clear'}
    </button>
  );
  return (
    <div className={`${classes.setting} ${classes.bindingEditor}`}>
      <span className="romd-eyebrow">{row ? `Player ${player + 1}` : 'All players'}</span>
      <h3 className="romd-section-heading">{title}</h3>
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
            <div className={classes.preview}>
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
              : 'This replaces every keyboard and controller mapping for all four players.'}
          </span>
        )}
      </div>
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
