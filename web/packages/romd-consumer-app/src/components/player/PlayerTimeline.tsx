import { VisuallyHidden } from '@mantine/core';
import type { TimelineMoment } from '@romd/player-protocol';
import { IconPlayerTrackPrevFilled } from '@tabler/icons-react';
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { DpadGlyph, FaceButtonGlyph, ShoulderGlyph } from './PadGlyphs';
import classes from './PlayerTimeline.module.css';
import { useMenuGamepad } from './useMenuGamepad';

const RULER_STEP_MS = 5000;

/** Checkpoints are about a second apart, so tenths would be false precision. */
function seconds(ms: number) {
  return Math.max(1, Math.round(ms / 1000));
}

function timecode(ms: number) {
  const total = seconds(ms);
  return `−${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** An editor's dock under the picture: a timecode, a ruler, and a filmstrip
 * of the recorded moments laid out by when they happened, so a stretch where
 * recording eased off shows as a wider frame. The native paused frame is the
 * Now endpoint. Other positions are only images until the player confirms a
 * checkpoint. */
export function PlayerTimeline({
  moments,
  busy,
  active,
  error,
  onFinish,
}: {
  moments: TimelineMoment[];
  busy: boolean;
  active: boolean;
  /** Why the last attempt to rewind changed nothing. */
  error?: string | null;
  onFinish(index: number | null): void;
}) {
  const [index, select] = useState(moments.length);
  const [urls, setUrls] = useState<string[]>([]);
  const [usingPad, setUsingPad] = useState(false);
  const rail = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previews = moments.map((point) => URL.createObjectURL(point.image));
    setUrls(previews);
    return () => {
      for (const url of previews) URL.revokeObjectURL(url);
    };
  }, [
    moments,
  ]);
  useEffect(() => {
    if (active && !busy) rail.current?.focus();
  }, [
    active,
    busy,
  ]);
  const age = moments[index]?.agoMs ?? 0;
  const span = moments[0].agoMs;
  const valueText = age
    ? `${seconds(age)} ${seconds(age) === 1 ? 'second' : 'seconds'} ago, moment ${index + 1} of ${moments.length}`
    : 'Now';
  const closest = (ms: number) => {
    let best = moments.length;
    let distance = Math.abs(ms);
    moments.forEach((point, i) => {
      const delta = Math.abs(point.agoMs - ms);
      if (delta < distance) {
        best = i;
        distance = delta;
      }
    });
    return best;
  };
  const step = (direction: number) =>
    select((current) => Math.max(0, Math.min(moments.length, current + direction)));
  const jump = (direction: number) =>
    select((current) => {
      const target = closest((moments[current]?.agoMs ?? 0) - direction * RULER_STEP_MS);
      // An adaptive recording can have a gap longer than the jump. Keep the
      // shoulder moving toward the next checkpoint in that case.
      return target === current
        ? Math.max(0, Math.min(moments.length, current + direction))
        : target;
    });
  const finish = (commit: boolean) => {
    if (active && !busy) onFinish(commit && index < moments.length ? index : null);
  };
  useMenuGamepad(
    active && !busy,
    (input) => {
      setUsingPad(true);
      if (input === 'left') step(-1);
      if (input === 'right') step(1);
      if (input === 'earlier') jump(-1);
      if (input === 'later') jump(1);
      if (input === 'select' || input === 'start') finish(true);
      if (input === 'back') finish(false);
    },
    'horizontal',
  );

  /** The moment whose frame lies under the pointer: each one runs from when
   * it was recorded up to the next. */
  const scrub = (event: PointerEvent<HTMLDivElement>) => {
    const recorded = event.currentTarget.querySelector('[data-recorded]')?.getBoundingClientRect();
    if (busy || !recorded?.width) return;
    const ms = span * (1 - (event.clientX - recorded.left) / recorded.width);
    // Moments run oldest first, so those at least this old end at the one wanted.
    const upTo = moments.filter((point) => point.agoMs >= ms).length;
    select(ms <= 0 ? moments.length : Math.max(0, upTo - 1));
  };
  const railKeys: Record<string, () => void> = {
    ArrowLeft: () => step(-1),
    ArrowDown: () => step(-1),
    ArrowRight: () => step(1),
    ArrowUp: () => step(1),
    PageUp: () => jump(1),
    PageDown: () => jump(-1),
    Home: () => select(0),
    End: () => select(moments.length),
    Enter: () => finish(true),
  };
  const handleRailKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const action = busy ? undefined : railKeys[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  };
  const rulerMarks = Array.from(
    {
      length: Math.floor(span / RULER_STEP_MS),
    },
    (_, mark) => (mark + 1) * RULER_STEP_MS,
  );

  return (
    <div
      ref={dialog}
      className={classes.timeline}
      role="dialog"
      aria-modal="true"
      aria-label="Rewind"
      aria-busy={busy}
      hidden={!active}
      onKeyDown={(event) => {
        setUsingPad(false);
        if (event.key === 'Escape') {
          event.preventDefault();
          finish(false);
        }
        if (event.key === 'Tab') {
          // The rail and the two actions are all there is to reach.
          event.preventDefault();
          const stops = Array.from(
            dialog.current?.querySelectorAll<HTMLElement>('[role="slider"], button:enabled') ?? [],
          );
          const at = stops.indexOf(document.activeElement as HTMLElement);
          stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
        }
      }}
    >
      {urls[index] && (
        <img
          className={classes.viewer}
          src={urls[index]}
          alt=""
        />
      )}
      <div
        className={classes.dock}
        style={
          {
            '--position': 1 - age / span,
            '--second': 1000 / span,
          } as CSSProperties
        }
      >
        <div className={classes.header}>
          <span className={`romd-eyebrow ${classes.title}`}>
            <IconPlayerTrackPrevFilled
              size={14}
              aria-hidden="true"
            />
            Rewind
          </span>
          <span
            className={classes.timecode}
            data-live={!age || undefined}
            aria-hidden="true"
          >
            {age ? timecode(age) : 'NOW'}
          </span>
          <span
            className={classes.counter}
            aria-hidden="true"
          >
            {age ? `${index + 1} / ${moments.length}` : 'Live'}
          </span>
        </div>
        <div
          ref={rail}
          className={classes.rail}
          role="slider"
          tabIndex={busy ? -1 : 0}
          aria-label="Recent gameplay"
          aria-valuemin={0}
          aria-valuemax={moments.length}
          aria-valuenow={index}
          aria-valuetext={valueText}
          aria-disabled={busy || undefined}
          onKeyDown={handleRailKey}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            scrub(event);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) scrub(event);
          }}
        >
          <div
            className={classes.ruler}
            aria-hidden="true"
          >
            {rulerMarks.map((mark) => (
              <span
                key={mark}
                style={
                  {
                    '--at': 1 - mark / span,
                  } as CSSProperties
                }
              >
                −{mark / 1000}s
              </span>
            ))}
          </div>
          <div
            className={classes.strip}
            aria-hidden="true"
          >
            <div
              className={classes.recorded}
              data-recorded=""
            >
              {moments.map((point, i) => (
                <span
                  key={point.agoMs}
                  className={classes.cell}
                  data-selected={i === index || undefined}
                  // Resuming from the selection discards what was recorded after it.
                  data-discarded={i > index || undefined}
                  style={{
                    flexGrow: point.agoMs - (moments[i + 1]?.agoMs ?? 0),
                  }}
                >
                  {urls[i] && (
                    <img
                      src={urls[i]}
                      alt=""
                      draggable={false}
                    />
                  )}
                </span>
              ))}
            </div>
            <span
              className={classes.live}
              data-selected={!age || undefined}
            >
              Now
            </span>
          </div>
          <span
            className={classes.playhead}
            aria-hidden="true"
          />
        </div>
        <VisuallyHidden role="status">{busy && age ? 'Rewinding…' : ''}</VisuallyHidden>
        <div className={classes.footer}>
          {error ? (
            <p
              className={classes.error}
              role="alert"
            >
              {error}
            </p>
          ) : (
            <div
              className={classes.hints}
              aria-hidden="true"
            >
              <span>{usingPad ? <DpadGlyph lit="horizontal" /> : <kbd>←→</kbd>} Step</span>
              <span>
                {usingPad ? (
                  <>
                    <ShoulderGlyph side="left" />
                    <ShoulderGlyph side="right" />
                  </>
                ) : (
                  <>
                    <kbd>PgUp</kbd>
                    <kbd>PgDn</kbd>
                  </>
                )}{' '}
                Jump 5 s
              </span>
            </div>
          )}
          <div className={classes.actions}>
            <button
              type="button"
              disabled={busy}
              onClick={() => finish(false)}
            >
              <span aria-hidden="true">
                {usingPad ? <FaceButtonGlyph lit="right" /> : <kbd>Esc</kbd>}
              </span>
              Cancel
            </button>
            <button
              type="button"
              data-primary=""
              disabled={busy}
              onClick={() => finish(true)}
            >
              <span aria-hidden="true">
                {usingPad ? <FaceButtonGlyph lit="bottom" /> : <kbd>Enter</kbd>}
              </span>
              {age ? `Rewind ${seconds(age)} s` : 'Resume'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
