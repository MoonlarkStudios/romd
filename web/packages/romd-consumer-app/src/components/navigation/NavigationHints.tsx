import { IconDeviceGamepad2, IconKeyboard } from '@tabler/icons-react';
import { FaceButtonGlyph, ShoulderGlyph } from '../player/PadGlyphs';
import classes from './NavigationHints.module.css';

export type InputMode = 'controller' | 'arrows';

export function alternateAction(target: HTMLElement) {
  const keyboard = target.closest('[data-controller-keyboard]');
  if (keyboard)
    return {
      label: 'Erase',
      button: keyboard.querySelector<HTMLElement>('[data-controller-action="erase"]'),
    };
  const shelf = target.closest('[data-controller-shelf]');
  const more = shelf?.querySelector<HTMLAnchorElement>('[data-controller-more]');
  if (more)
    return {
      label: more.pathname.startsWith('/collections/') ? 'Collection' : 'See all',
      button: more,
    };
  const save = target.closest('li')?.querySelector<HTMLButtonElement>('.romd-play-later-icon');
  if (save && !save.matches('[aria-disabled=true]'))
    return {
      label: save.getAttribute('aria-pressed') === 'true' ? 'Unsave' : 'Play Later',
      button: save,
    };
  const next = target
    .closest('.romd-spotlight-carousel')
    ?.querySelectorAll<HTMLElement>('.romd-spotlight-control')[1];
  if (next)
    return {
      label: 'Next pick',
      button: next,
    };
}

export function describeFocus(item: HTMLElement, overlay: boolean) {
  const label =
    item.dataset.controllerLabel ??
    item.getAttribute('aria-label') ??
    (item instanceof HTMLInputElement
      ? (item.labels?.[0]?.textContent ?? item.placeholder)
      : null) ??
    item.textContent?.trim();
  const typing = Boolean(item.closest('[data-controller-keyboard]'));
  return {
    label: typing ? 'Keyboard' : label,
    system: item.dataset.controllerSystem,
    alternate: alternateAction(item)?.label,
    select:
      item instanceof HTMLSelectElement
        ? 'Change'
        : item.matches('input[type=search]')
          ? 'Type'
          : 'Select',
    overlay,
    typing,
    submit: item
      .closest('[data-controller-keyboard]')
      ?.querySelector('[data-controller-action="done"]')?.textContent,
  };
}

export function NavigationHints({
  mode,
  hint,
  home,
}: {
  mode: InputMode;
  hint: ReturnType<typeof describeFocus>;
  home: boolean;
}) {
  const controller = mode === 'controller';
  return (
    <div
      className={classes.bar}
      aria-hidden="true"
    >
      <div className={classes.context}>
        {controller ? <IconDeviceGamepad2 size={23} /> : <IconKeyboard size={22} />}
        <span className="romd-card-title">{hint.label}</span>
        {hint.system && <span className="romd-metadata">{hint.system}</span>}
      </div>
      <div className={`romd-body ${classes.actions}`}>
        {hint.typing && controller && (
          <span>
            <kbd>Start</kbd> {hint.submit}
          </span>
        )}
        {!hint.overlay && controller && (
          <span className={classes.shoulders}>
            <kbd>Start</kbd> Menu
          </span>
        )}
        {!hint.overlay && controller && (
          <span className={classes.shoulders}>
            <ShoulderGlyph side="left" />
            <ShoulderGlyph side="right" /> Sections
          </span>
        )}
        {!hint.overlay && !controller && (
          <span className={classes.shoulders}>
            <kbd>?</kbd> Menu
          </span>
        )}
        {!hint.overlay && (
          <span>{controller ? <FaceButtonGlyph lit="top" /> : <kbd>/</kbd>} Search</span>
        )}
        {hint.alternate && (controller || !hint.typing) && (
          <span>
            {controller ? <FaceButtonGlyph lit="left" /> : <kbd>X</kbd>} {hint.alternate}
          </span>
        )}
        <span>
          {controller ? <FaceButtonGlyph lit="right" /> : <kbd>Esc</kbd>}
          {hint.overlay ? 'Close' : home ? 'Home' : 'Back'}
        </span>
        <span>
          {controller ? <FaceButtonGlyph lit="bottom" /> : <kbd>Enter</kbd>} {hint.select}
        </span>
      </div>
    </div>
  );
}
