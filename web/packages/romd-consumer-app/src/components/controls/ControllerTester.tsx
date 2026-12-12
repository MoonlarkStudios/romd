import { IconActivity, IconArrowRight, IconKeyboard } from '@tabler/icons-react';
import { useEffect, useRef } from 'react';
import type { EditorBindings } from '../../controls/editor';
import { controlKeyLabel } from '../../controls/emulatorjs/defaults';
import shell from '../player/PlayerShell.module.css';
import type { useBindingEditor } from '../player/useBindingEditor';
import { ControllerDiagram } from './ControllerDiagram';
import classes from './ControllerTester.module.css';
import { PadLabel } from './PadLabel';
import { useControllerTest } from './useControllerTest';

export function TestControllerButton({ editor }: { editor: ReturnType<typeof useBindingEditor> }) {
  return (
    <button
      type="button"
      className={`${shell.slotAction} ${classes.launch}`}
      hidden={!!editor.edit}
      onClick={(event) =>
        editor.begin(event.currentTarget, {
          action: 'test',
        })
      }
      aria-label="Test controller"
    >
      <IconActivity
        size={20}
        aria-hidden="true"
      />{' '}
      Test<span> controller</span>
    </button>
  );
}

interface Props {
  bindings: EditorBindings;
  standalone: boolean;
  player: number;
  label: string;
  onDone: () => void;
}

export function ControllerTester({ bindings, standalone, player, label, onDone }: Props) {
  const live = useControllerTest(bindings, player, standalone, onDone);
  const done = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    done.current?.focus();
  }, []);
  const connected = live.slot !== undefined;
  return (
    <>
      <ControllerDiagram
        system={bindings.system}
        label={label}
        editing
        live={live}
      />
      <section
        className={`${shell.setting} ${classes.panel}`}
        aria-label="Controller test"
      >
        <div className={classes.status}>
          <span className="romd-eyebrow">
            Player {player + 1}
            <span className={classes.system}> · {label}</span>
          </span>
          <span className="romd-metadata">
            <IconKeyboard
              size={17}
              aria-hidden="true"
            />
            {live.slot === undefined ? (
              'Keyboard'
            ) : (
              <>
                Keyboard + <span>Controller {live.slot + 1}</span>
              </>
            )}
          </span>
        </div>
        <h3 className="romd-section-heading">Test controller</h3>
        {live.stick && <StickPlot {...live.stick} />}
        <div className={classes.inputs}>
          {live.signals.length ? (
            live.signals.map(({ input, actions }) => (
              <div
                className={classes.signal}
                key={input.kind + (input.kind === 'key' ? input.code : input.index)}
              >
                <span>
                  {input.kind === 'key' ? (
                    <kbd className={shell.key}>
                      {controlKeyLabel(input.code) || `Key ${input.code}`}
                    </kbd>
                  ) : (
                    <PadLabel
                      input={input}
                      standard={live.standard}
                    />
                  )}
                </span>
                <IconArrowRight
                  size={17}
                  aria-label="maps to"
                />
                <strong>{actions.join(' + ') || 'Unmapped'}</strong>
              </div>
            ))
          ) : (
            <span className={shell.settingNote}>
              {connected
                ? 'Press a key or button, or move a stick to see what it controls.'
                : live.unavailable
                  ? 'Press a key to test it. Check site permissions to allow controllers.'
                  : !standalone && bindings.pads.length
                    ? `Press a key or assign a controller to Player ${player + 1} in Controls.`
                    : 'Press a key to test it. Connect a controller and press a button to test it too.'}
            </span>
          )}
        </div>
        <div className={classes.footer}>
          <button
            className={shell.slotAction}
            type="button"
            ref={done}
            onClick={onDone}
          >
            Done
          </button>
          <span className="romd-metadata">
            {!live.standard ? 'Esc to exit' : 'Esc or hold Select + Start'}
          </span>
        </div>
      </section>
    </>
  );
}

function StickPlot({ x, y }: { x: number; y: number }) {
  const travel = Math.min(1, Math.hypot(x, y));
  const percent = Math.round(travel * 100);
  const radius = 45 / Math.max(1, Math.hypot(x, y));
  const dx = radius * x;
  const dy = radius * y;
  return (
    <div className={classes.stick}>
      <svg
        viewBox="-55 -55 110 110"
        aria-hidden="true"
      >
        <circle
          r="46"
          fill="var(--romd-surface-deepest)"
          stroke="var(--romd-border-strong)"
          strokeWidth="2"
        />
        <circle
          r="23"
          fill="none"
          stroke="var(--romd-border-strong)"
          strokeDasharray="3 3"
        />
        <path
          d="M-47 0H47M0-47V47"
          stroke="var(--romd-border-strong)"
        />
        <line
          x1="0"
          y1="0"
          x2={dx}
          y2={dy}
          stroke="currentColor"
          strokeWidth="2.5"
        />
        <circle
          cx={dx}
          cy={dy}
          r="6"
          fill="currentColor"
        />
      </svg>
      <div>
        <strong>Control stick</strong>
        <span className="romd-metadata">
          X {x.toFixed(3)} · Y {y.toFixed(3)}
        </span>
        <span className={classes.travel}>{percent}% travel</span>
      </div>
    </div>
  );
}
